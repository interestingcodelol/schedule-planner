# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub. Open the repository's **Security** tab and choose **Report a vulnerability**. Please don't open a public issue for a security problem.

If you can't use GitHub, email **hello@koenvandenbrand.com**.

You can expect an acknowledgement within a few days. This is a small volunteer project, so fixes are best effort. You'll be credited in the advisory unless you ask otherwise.

## Supported versions

Only the live site and the latest commit on `main` are supported.

## Scope

Schedule Planner runs entirely in your browser. It has no server or account. The only network request it makes is to check its own site for a newer version, and that request carries none of your data. Your plans stay in your browser's local storage and in any backup files you export.

In scope:

- Script injection through imported backups, pasted text or calendar export fields.
- A way for another site to read or change your saved planner data.
- A backup import that corrupts or silently overwrites existing data.

Out of scope:

- Someone with access to your unlocked device or browser profile reading your saved data.
- Calculation questions about leave policy. Please open a normal issue for those.
