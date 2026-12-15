# Drawing library studies

Run these commands from the repository root with dependencies installed. The output lives in
a temporary directory. Open the printed path in a browser. No server or account is needed.

```sh
out=$(mktemp -d)
cp docs/studies/index.html "$out/"
npx --no-install esbuild docs/studies/index.tsx --bundle --jsx=automatic --outfile="$out/study.js"
echo "$out/index.html"
```

Find a drawing by shape in Gallery, by name in Index and by position on Desk. Open it, change
the paper, draw, undo and switch layouts while keeping the drawing open. Compare bottom, side and
top pen controls on a laptop and tablet. On narrow phones the side controls move to the bottom.

All examples are synthetic. Blank canvas opens one scratch space. Ink lives in the tab until
reload. The prototype tests layout and reach. It lacks production pen smoothing, zoom, persistence
and file import. The three layouts are alternatives for evaluation. None ships with the app.
