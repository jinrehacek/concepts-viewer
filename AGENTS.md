# Concepts Viewer

- Delegate research and information retrieval to GPT-6.2 Sol subagents on low reasoning.
- For requested changes, commit and push your work on a branch and open a PR. Keep unrelated edits out.
- Only the owner decides whether to merge. Never merge or enable auto-merge without explicit approval for that PR.
- "Deploy" means the test instance on port 8449. Use T3's Deploy latest. `deploy.sh` also updates production.
- Use React, Tailwind, Radix and Lucide for new UI. Use the shared dialog instead of `prompt()`.
- Keep pen input and rendering outside React. Preserve viewer import order. The viewer and React bundle each load their own copy of `bridge.ts`, so keep it stateless.
- Before changing saves or reconnects, read [docs/offline.md](docs/offline.md). Test an offline edit across a reload and reconnect.
- Add tests for regressions that matter. Skip assertions about incidental markup and styling.
