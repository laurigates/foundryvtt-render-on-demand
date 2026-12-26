# foundryvtt-render-on-demand — task runner. Run `just` (or `just --list`) for recipes.

# Show available recipes.
default:
    @just --list

# Run the Vite dev server (proxies to Foundry on :30000 with HMR).
dev:
    bun run dev

# Build the ESM bundle + static assets to dist/.
build:
    bun run build

# Typecheck the TypeScript source (tsc --noEmit).
typecheck:
    bun run typecheck

# Lint TS/JSON with biome (no changes).
lint:
    bun run lint

# Check that the tests catch bugs: Stryker breaks src/ one small change at a time.
mutation *args:
    bun run test:mutation {{args}}

# Auto-format + auto-fix with biome.
format:
    bun run lint:fix

# Run the Vitest suite.
test:
    bun run test

# Run the Vitest suite with coverage; fails below the thresholds in vitest.config.ts.
coverage:
    bun run test:coverage

# Remove build and coverage output.
clean:
    rm -rf dist coverage

# Typecheck + build + lint + tests with coverage — the local CI gate.
check: typecheck build lint coverage
