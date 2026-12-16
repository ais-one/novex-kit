## Creating a New App or Service

Create a backend app by copying one of the template apps under `apps/` by hand. There's no CLI.

| Template                                                      | Use when                                                                                                               |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| [`apps/sample-rest-app-v2`](../apps/sample-rest-app-v2)       | REST API on the clean architecture (controller → service → repository, strict TypeScript, Knex)                        |
| [`apps/sample-queue-consumer`](../apps/sample-queue-consumer) | Kafka queue consumer on the clean architecture (strict TypeScript)                                                     |
| [`apps/sample-api`](../apps/sample-api)                       | Express app on the shared `preRoute()` / `postRoute()` setup (plain JS/TS, not the strict clean-architecture layering) |

The clean-architecture rules are in [CLAUDE.md](../.claude/CLAUDE.md#clean-architecture-controller--service--repository).

### Steps

1. Copy the template folder to a new folder in `apps/`, named by the [naming rules](#naming-rules). Leave out `node_modules` and local files git doesn't track, such as `.env` and `.env.local`:

   ```bash
   cp -R apps/sample-rest-app-v2 apps/my-new-service
   rm -rf apps/my-new-service/node_modules apps/my-new-service/.env apps/my-new-service/.env.local
   ```

2. Set `name` in the new app's `package.json` to `@apps/<app-name>` (e.g. `@apps/my-new-service`).
3. Search the copy for the template's name (`grep -rn sample-rest-app-v2 apps/my-new-service`) and change it wherever it identifies the app, such as paths in the `Dockerfile` or a service name in `.env.json`.
4. Set up its configuration:
   - `.env.json`: non-sensitive structured settings.
   - `.env`: development secrets. If the template has a `.env.sample` (`sample-rest-app-v2` does), copy it to `.env` and fill it in.
   - Never commit secrets. Outside development, inject them from environment variables or a secret manager.
5. Run `npm install` from the repository root. The `apps/*` workspace glob picks up the new folder; commit the `package-lock.json` change with the app.
6. Start it: `npm run start --workspace apps/my-new-service`.

Never develop directly in `sample-*` templates: copy them first.

### Naming Rules

Application names must:

- use lowercase letters
- use numbers when needed
- use hyphens (`-`) to separate words
- start with a letter or number

Valid examples:

```text
payment-service
user-api
notification-worker
order-service-v2
```

Invalid examples:

```text
PaymentService
payment_service
payment service
```

### Adding a New Template

To add a new backend template, create it as its own `sample-*` app under `apps/` and add it to the table above. Don't turn an app created from a template into a template: apps created from templates are userland code.

---

## Creating a New Frontend App

Copy one of the two Vue templates. Pick the one that matches your needs:

| Template                                                | Use when                                                                                             |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| [`apps/sample-vue-full`](../apps/sample-vue-full)       | Building a full app — routing, auth views, UI framework, state, monitoring and mocking already wired |
| [`apps/sample-vue-minimal`](../apps/sample-vue-minimal) | Starting from scratch or building a micro-frontend — just Vue + Vite                                 |

**`sample-vue-full` includes:** Vue Router with a public/secure layout split, Pinia, Ant Design Vue, Sentry error monitoring, MSW (Mock Service Worker) for API mocking in development, PWA support, a Playwright e2e setup, and pre-built sign-in, sign-up, dashboard and OAuth callback views.

**`sample-vue-minimal` includes:** Vue + Vite only — a single `App.vue` + `Hello.vue`, no router, UI framework or state management.

To create the app:

1. Copy the chosen template to a new folder in `apps/`, named in kebab-case, and set `name` in its `package.json`.
2. Edit its environment files:
   - `.env` — common to every environment (local, not committed)
   - `.env.[MODE]` — per mode, picked by `npx vite build --mode <mode>`; the default mode is `development` (`.env.development`); `sample-vue-full` also has `.env.mocked` for MSW
3. Run `npm install` from the repository root.
4. `sample-vue-full` only — menu routes are defined in the `ROUTES` property:
   - Use kebab-case; paths are converted to capitalized menu labels in the UI.
   - Only one submenu level: `/first-level`, `/submenu/second-level`.
   - Component paths are relative to `setups/` (e.g. `'../views/SignIn.vue'`) or use the `@common/vue` alias (e.g. `'@common/vue/views/...'`).

Never develop directly in the `sample-vue-*` templates — copy them first. Running the templates themselves: [install.md](install.md#run-minimal-vue-application).
