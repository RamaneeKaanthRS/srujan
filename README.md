# VoiceLock AI — React frontend

Standalone Vite/React source for the VoiceLock AI Python/FastAPI backend. This is not a standalone biometric authenticator; verification and protected dashboard content require the real backend from the full project.

## Build locally

Prerequisite: Node.js 22+.

```sh
npm install
npm run build
```

Vite writes the production output to `dist/`. `npm run dev` starts the local development server at http://localhost:5173 and proxies `/api` to http://127.0.0.1:8000. Start the original Python backend separately. `npm run preview` previews the build; set VITE_API_BASE before building if the preview uses a separate API origin.

## Deploy to Vercel

1. Extract the archive and push the contents of VoiceLock-React to a Git repository. Import it into Vercel.
2. Select Vite, repository root, Node.js 22.x, `npm run build`, and `dist`. The included `vercel.json` specifies the build and output directory.
3. Deploy the Python backend separately on a reachable HTTPS host. Set `VITE_API_BASE` in Vercel's environment variables to its origin (e.g. `https://your-backend.example.com`, without `/api`). Redeploy after changing it.
4. Set `CORS_ORIGINS` on the Python backend to the actual frontend origin (e.g. `https://your-project.vercel.app`). Configure its database and secrets using the full project documentation.
5. Allow microphone access and enroll your voice. The browser needs HTTPS or localhost.

Never put database credentials or application secrets in VITE_ variables; those variables become public browser code.

## Build status

The original JSX source passed a TypeScript parser syntax check. A Vite production build was attempted in the preparation environment, but dependency installation failed because npm registry DNS resolution was unavailable. No verified compiled `dist` folder is included. Vercel or a local internet-connected environment must install dependencies and run the build.
