# Lead enrollment

Use the assigned local session. `doctor --job <job>` obtains or renews a lease only for that job; do not pass `--root`, `--as` or `MADANG_AGENT`. Ask the owner to enable local lead keys if they are off. Do not inspect the client home, change settings or remove a binding to get a lease.

If no lease applies, use `status` (see `./docs/reference.md`, “Which key a command uses”). Stop on a missing host ID, denial or mismatch. Only with the owner's explicit room patterns and lifetime, use a fresh label and the verified host ID:
`lead issue --label <label> --rooms "<patterns>" --ttl <hours> --bind "<host id>" --root`. Require `replaced: 0` and match `status` to the receipt.

Leave automatic leases to expire. With cleanup approval return only your manual key: `lead return --label <label> --root`; verify `returned: true`. Never use `lead revoke` to clean up.
