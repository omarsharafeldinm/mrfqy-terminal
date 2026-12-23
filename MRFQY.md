# Mrfqy Terminal fork

Based on [Termix](https://github.com/LukeGus/Termix) **v26.12.2** (Apache-2.0). Product branch: **`mrfqy`**.

## Environment (Coolify)

| Variable | Purpose |
|----------|---------|
| `ALLOW_PASSWORD_LOGIN=false` | Mrfqy ID only |
| `ALLOW_REGISTRATION=false` | No local sign-up |
| `EXTERNAL_ALLOW_REGISTRATION=true` | First OIDC login creates user |
| OIDC plugin issuer | `https://api.mrfqy.com/api/v1/oidc` |

Redirect URI: `https://terminal.mrfqy.com/users/oidc/callback`

Dedicated egress IP + host firewall (SSH allow-list) — see monorepo runbook.

## Image

Target: `ghcr.io/omarsharafeldinm/mrfqy-terminal:26.12.2-mrfqy.1`