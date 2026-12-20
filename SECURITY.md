# Security Policy

- Runtime security controls, threat model, accepted gaps, and hardening decisions: [docs/SECURITY.md](docs/SECURITY.md).
- Secret rotation and production-only secret scoping: [docs/SECRET_ROTATION.md](docs/SECRET_ROTATION.md).
- Deployment, migrations, and preview/production isolation: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

Report vulnerabilities privately to the repository owner (see `.github/CODEOWNERS`). Do not include production secrets or user data in reports. Rotate any secret that may have been exposed per `docs/SECRET_ROTATION.md`.
