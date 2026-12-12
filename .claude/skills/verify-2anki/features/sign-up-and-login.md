# Sign-up and login

Register, log in, magic links and password reset.

## API routes

- `POST /api/users/register`
- `POST /api/users/login`
- `POST /api/users/magic-link`
- `POST /api/users/magic/confirm`
- `POST /api/users/new-password`

## Entry files

- `web/src/pages/LoginPage/`
- `web/src/pages/RegisterPage/`
- `web/src/pages/MagicLinkPage/`
- `web/src/pages/ForgotPasswordPage/`
- `web/src/pages/NewPasswordPage/`
- `src/routes/UserRouter.ts`
- `src/services/AuthenticationService.ts`

## How to verify

Look only:

```bash
node .claude/skills/verify-2anki/scripts/drive.mjs smoke /login
node .claude/skills/verify-2anki/scripts/drive.mjs smoke /register
```
