# Upload and deploy to Vercel

1. Extract this archive into the root of the repository you will connect to Vercel. `package.json` should be at the repository root.
2. Commit and push the extracted files to your chosen branch.
3. Connect the existing Cortex Vercel project to that repository and select the intended production branch. Keep the project root at the repository root and retain its existing environment variables/settings.
4. Wait for the production deployment to finish and become `READY`/`PROMOTED`.
5. Smoke-test `/app` and `/` on the production domain.

The archive includes the pending chat UI changes and local SEO landing-page assets. It intentionally excludes `.env` files, dependency folders, generated build output, and local agent tooling. `.env.example` contains blank variable names only; keep real credentials in Vercel Environment Variables, not in Git.
