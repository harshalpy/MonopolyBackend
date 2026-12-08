# Security Policy

## Supported versions

Security fixes are applied on the `master` branch of this repository.

## Reporting a vulnerability

Please **do not** open a public GitHub issue for security problems.

Email the maintainer through the contact listed on the GitHub profile for
[harshalpy](https://github.com/harshalpy), or open a **private** security advisory on this
repository (GitHub → Security → Advisories → New draft security advisory).

Include:

- Affected repository and commit or release
- Steps to reproduce
- Impact (auth bypass, data exposure, RCE, privilege escalation, etc.)

You should receive an acknowledgement within a few days. Please give us time to patch before
any public disclosure.

## Scope notes

- Production secrets live only on the deploy host (and any host secret store you use), never in git.
- `.env` is gitignored. `.env.example` uses placeholders only. `.env.test` (if present) must use
  localhost URLs and throwaway passwords.
- Do not publish Postgres or Redis ports on a public interface.
- Prefer SSH keys over password auth for deploy hosts when you self-host.
