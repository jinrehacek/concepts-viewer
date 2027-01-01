import { CirclePlus, FolderPlus, Pencil } from 'lucide-react';
import { useRef, useState } from 'react';
import { Sheet } from './dialog';
import { Button } from './shadcn/button';

export interface Naming {
  kind: 'drawing' | 'folder';
  initial?: string;
  submit: (value: string) => Promise<void>;
}

export function NameDialog({ request, close }: { request: Naming; close: () => void }) {
  const { kind, initial, submit } = request;
  const [name, setName] = useState(initial ?? '');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const label = kind === 'drawing' ? 'Drawing name' : 'Folder name';
  const title = (initial ? 'Rename ' : 'New ') + kind;
  const Icon = initial ? Pencil : kind === 'drawing' ? CirclePlus : FolderPlus;
  return (
    <Sheet
      open
      onOpenChange={open => {
        if (!open && !saving) close();
      }}
      title={title}
      icon={<Icon />}
    >
      <form
        className="flex flex-col gap-[12px]"
        onSubmit={async event => {
          event.preventDefault();
          if (saving) return;
          const value = name.trim();
          if (!value) {
            setError('Enter a ' + kind + ' name.');
            field.current?.focus();
            return;
          }
          setSaving(true);
          try {
            await submit(value);
            close();
          } catch (reason) {
            setSaving(false);
            setError(reason instanceof Error ? reason.message : 'Check your connection and try again.');
            field.current?.focus();
          }
        }}
      >
        <label className="flex flex-col gap-[6px] text-[14px]">
          {label}
          <input
            ref={field}
            className="name-field"
            value={name}
            onChange={event => {
              setName(event.target.value);
              setError('');
            }}
            readOnly={saving}
            maxLength={kind === 'drawing' ? 120 : 80}
            aria-invalid={!!error}
            aria-describedby={error ? 'name-error' : undefined}
            placeholder={kind === 'drawing' ? 'Untitled drawing' : 'New folder'}
          />
        </label>
        {error && (
          <div id="name-error" role="alert" className="text-[14px] text-[#a32018]">
            {error}
          </div>
        )}
        <div className="flex justify-end gap-[8px]">
          <Button variant="ghost" type="button" disabled={saving} onClick={close}>
            Cancel
          </Button>
          <Button size="wide" type="submit" disabled={saving}>
            {saving ? 'Saving…' : initial ? 'Save' : 'Create'}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}
