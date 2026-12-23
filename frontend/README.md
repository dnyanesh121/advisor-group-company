# React + Vite

## Tests

- `npm test`: unit tests (`node --test`, in `tests/`).
- `npm run test:e2e`: Playwright browser tests of the enquiry forms against a mocked API. Before the first run, install Chromium with `npx playwright install --with-deps chromium`. See [e2e/README.md](e2e/README.md) for running them, strict accessibility mode (`E2E_A11Y_STRICT=1`), the API mock and network isolation, and the known limitations.

Both run in CI (`.github/workflows/frontend-ci.yml`).

## Vite template notes

This template provides a minimal setup to get React working in Vite with HMR and some Oxlint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the Oxlint configuration

If you are developing a production application, we recommend using TypeScript with type-aware lint rules enabled. Check out the [TS template](https://github.com/vitejs/vite/tree/main/packages/create-vite/template-react-ts) for information on how to integrate TypeScript and Oxlint's TypeScript related rules in your project.
