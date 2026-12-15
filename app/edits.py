"""Revision-aware saves shared by all transports."""

import json
import math
import os
import re

from storage import edits_lock, write_json

KEEP_REVISIONS = 50  # past edit states kept per note, in history/, to merge saves that crossed
PAPER_KINDS = ('plain', 'dotted', 'square', 'ruled')
PAPER_SPACING = (1.0, 200.0)  # canvas units, which are millimetres
KEEP_SAVES = 200  # ids of recent saves, in history/saves.json, so a save resent after a lost answer applies once


def clean_edits(edits):
    """Normalize known fields and retain stroke metadata from newer viewers.
    An optional `save` id names one attempt, so a resent save is applied once."""
    save = edits.get('save')
    if save is not None and not valid_id(save):
        raise ValueError
    edits = {k: v for k, v in edits.items() if k != 'save'}

    def matrix(v):
        if len(v) not in (2, 6):
            raise ValueError
        return [float(x) for x in v]

    clean = {kind: {str(int(k)): matrix(v) for k, v in edits.get(kind, {}).items()} for kind in ('strokes', 'images')}
    clean['hidden'] = sorted({int(x) for x in edits.get('hidden', [])})
    clean['hiddenImages'] = sorted({int(x) for x in edits.get('hiddenImages', [])})
    clean['colors'] = {str(int(k)): int(v) & 0xFFFFFFFF for k, v in edits.get('colors', {}).items()}
    # A reset sends {}. Distinguish it from a pre-layer tab saving an empty ink list.
    if not edits or 'layers' in edits:
        clean['assignments'] = {str(int(k)): v for k, v in edits.get('assignments', {}).items()}
        clean['widths'] = {str(int(k)): float(v) for k, v in edits.get('widths', {}).items()}
        if any(not valid_id(v) for v in clean['assignments'].values()):
            raise ValueError
        if any(not math.isfinite(w) or w <= 0 for w in clean['widths'].values()):
            raise ValueError
        clean['layers'] = {}
        for key, name in edits.get('layers', {}).items():
            if not valid_id(key) or not isinstance(name, str) or not 1 <= len(name.strip()) <= 64:
                raise ValueError
            clean['layers'][key] = name.strip()
    if 'paper' in edits:
        clean['paper'] = clean_paper(edits['paper'])
    clean['ink'] = [clean_ink(i) for i in edits.get('ink', [])]
    ids = [i['id'] for i in clean['ink']]
    if len(set(ids)) != len(ids) or any(not valid_id(k) for k in ids):
        raise ValueError
    if save is not None:
        clean['save'] = save
    return clean


def clean_paper(paper):
    """The drawing's background: a pattern and its spacing in canvas units. Viewers that predate it never send it."""
    kind, spacing = paper['kind'], float(paper['spacing'])
    if kind not in PAPER_KINDS or not math.isfinite(spacing):
        raise ValueError
    return dict(kind=kind, spacing=min(PAPER_SPACING[1], max(PAPER_SPACING[0], spacing)))


def valid_id(key):
    return isinstance(key, str) and re.fullmatch(r'[a-zA-Z0-9-]{1,80}', key)


def clean_ink(i):
    out = dict(
        i,
        id=i['id'],
        p=[float(x) for x in i['p']],
        w=float(i['w']),
        c=int(i['c']) & 0xFFFFFFFF,
        s=bool(i.get('s')),
        h=bool(i.get('h')),
        t=float(i.get('t', 0)),
    )
    if 'layer' in i and not valid_id(i['layer']):
        raise ValueError
    if 'replaySource' in i and not valid_id(i['replaySource']):
        raise ValueError
    if 'replayOrder' in i and (type(i['replayOrder']) is not int or not 0 <= i['replayOrder'] < 2**53):
        raise ValueError
    if 'q' in i:  # width factor per point from pen pressure, 128 = the stroke's width
        q = [int(v) for v in i['q']]
        if len(q) * 2 != len(out['p']) or any(not 0 <= v <= 255 for v in q):
            raise ValueError
        out['q'] = q
    return out


def merge_edits(base, mine, theirs):
    """Three-way merge of edit states: what this save changed since base, applied on top of what's stored now.
    Where both sides moved or recoloured the same item, this save wins."""
    out = {}
    for kind in ('strokes', 'images', 'colors', 'layers', 'assignments', 'widths'):
        b, m = base.get(kind, {}), mine.get(kind, {})
        merged = dict(theirs.get(kind, {}))
        for k in b.keys() | m.keys():
            if m.get(k) != b.get(k):
                if k in m:
                    merged[k] = m[k]
                else:
                    merged.pop(k, None)
        if kind in ('strokes', 'images', 'colors') or merged or kind in mine:
            out[kind] = merged
    for kind in ('hidden', 'hiddenImages'):
        b, m, t = set(base.get(kind, [])), set(mine.get(kind, [])), set(theirs.get(kind, []))
        out[kind] = sorted((t | (m - b)) - (b - m))
    paper = mine.get('paper') if mine.get('paper') != base.get('paper') else theirs.get('paper')
    if paper is not None:
        out['paper'] = paper

    before, after, merged = ({i['id']: i for i in state.get('ink', [])} for state in (base, mine, theirs))
    for key in before.keys() - after.keys():
        merged.pop(key, None)
    for key, stroke in after.items():
        if before.get(key) != stroke:
            merged[key] = stroke
    out['ink'] = list(merged.values())
    return out


def keep_pressure(mine, current):
    """A tab still running a viewer from before pressure was saved sends its ink without it. Keep what's stored."""
    stored = {i['id']: i['q'] for i in current.get('ink', []) if 'q' in i}
    ink = [
        dict(i, q=stored[i['id']]) if 'q' not in i and len(stored.get(i['id'], ())) * 2 == len(i['p']) else i
        for i in mine.get('ink', [])
    ]
    return dict(mine, ink=ink) if 'ink' in mine else mine


class Conflict(Exception):
    pass


def read_edits(target):
    try:
        with open(f'{target}/edits.json') as f:
            state = json.load(f)
    except FileNotFoundError:
        return {}
    # Pre-ID files get the same identifiers in all tabs until the next save.
    for index, stroke in enumerate(state.get('ink', [])):
        stroke.setdefault('id', f'legacy-{index}')
    return state


def save_edits(target, mine, base_rev, drawing, continuation=False):
    save = mine.get('save')
    mine = {k: v for k, v in mine.items() if k != 'save'}
    history = f'{target}/history'
    with edits_lock:
        with open(f'{target}/notes.json') as f:
            meta = json.load(f)
            if not drawing or drawing != meta.get('generation', meta.get('fingerprint')):
                raise Conflict('replaced')
        done = {}
        if save is not None:
            try:
                with open(f'{history}/saves.json') as f:
                    done = json.load(f)
            except FileNotFoundError:
                pass
            if save in done:
                rev, merged = done[save]
                return rev, merged
        current = read_edits(target)
        rev = current.pop('rev', 0)
        # Older tabs know nothing about layers. An empty reset still clears them.
        if 'layers' not in mine and 'layers' in current and 'ink' in mine:
            groups = {i['id']: i['layer'] for i in current.get('ink', []) if 'layer' in i}
            ink = [dict(i, layer=groups[i['id']]) if i['id'] in groups else i for i in mine['ink']]
            mine = dict(
                mine,
                layers=current['layers'],
                assignments=current.get('assignments', {}),
                widths=current.get('widths', {}),
                ink=ink,
            )
        mine = keep_pressure(mine, current)
        # The paper is a setting of the drawing, not an edit: a save without it, from an older viewer or a reset,
        # keeps what's stored.
        # The sender hasn't seen that paper, so the reply asks it to catch up, as after a merge.
        carried = 'paper' not in mine and 'paper' in current
        if carried:
            mine = dict(mine, paper=current['paper'])
        os.makedirs(history, exist_ok=True)
        if not os.path.exists(f'{history}/{rev}.json'):
            write_json(f'{history}/{rev}.json', current)
        result = mine
        if continuation or base_rev != rev:
            # After a merge, queued edits are relative to the sender's previous
            # snapshot. They have not yet seen the other tab's changes.
            suffix = '.local' if continuation else ''
            try:
                with open(f'{history}/{base_rev}{suffix}.json') as f:
                    base = json.load(f)
            except FileNotFoundError:
                raise Conflict('expired') from None
            if any('id' not in stroke for stroke in base.get('ink', [])):
                raise Conflict('expired')
            result = merge_edits(base, mine, current)
        rev += 1
        merged = result != mine or carried
        if merged:
            write_json(f'{history}/{rev}.local.json', mine)
        write_json(f'{history}/{rev}.json', result)
        write_json(f'{target}/edits.json', dict(result, rev=rev))
        if save is not None:
            done[save] = [rev, merged]
            write_json(f'{history}/saves.json', dict(list(done.items())[-KEEP_SAVES:]))
        for name in os.listdir(history):
            match = re.fullmatch(r'(\d+)(?:\.local)?\.json', name)
            if match and int(match[1]) <= rev - KEEP_REVISIONS:
                os.remove(f'{history}/{name}')
        return rev, merged
