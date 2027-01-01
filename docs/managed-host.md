**English** | [한국어](managed-host.ko.md)

# Register managed work on a PC host

Run Madang and Ilson under the same Windows account. Managed work is off by default. The owner runs these commands locally. Never execute a configuration received from the server or a room.

## Before registration

1. Connect the PC to Madang. The host stores `host.json` and private records in `$HOME\.madang\host` or the directory selected by `MADANG_HOST_HOME`. Keep workers out of that folder.
2. Use Node.js 24.2 or later and an Ilson installation with managed commands. Create the worker connection and agent first. The connection must use **manual grants**: the agent policy that Ilson turns on for new connections is unsupported. Use the host's `ILSON_HOME` for these commands.
3. For verification, create a separate verifier with the owner's Ilson CLI. The verifier, worker and `source.root` should refer to the same project directory. This example pins the arguments of `node-check`. Set the program path to your approved executable.

```powershell
$Ilson = 'D:\Tools\Ilson'
$HostDir = if ($env:MADANG_HOST_HOME) { $env:MADANG_HOST_HOME } else { Join-Path $HOME '.madang\host' }
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
@'
{"label":"review","verifierAgent":"review","folders":["D:\\Work\\demo"],"commands":"named","programs":[{"name":"node-check","path":"C:\\Program Files\\nodejs\\node.exe","args":["--check","index.js"]}],"hours":8}
'@ | node (Join-Path $Ilson 'src\cli.ts') host-verifier init --json
node (Join-Path $Ilson 'src\cli.ts') host-registration --json
```

Initialize each verifier once. Select the worker and verifier by their local `connection` and `agent` fields. Ilson protects the credential under your user account. Keep connection IDs, agent names, tokens and private keys local.

## Enable managed work

Stop the host and run the following command in the Madang application directory. Supply the real server origin, PC ID, two UUIDs and file list. The server sees the label and logical check IDs, so keep paths and secrets out of them.

```powershell
@'
{
  "enabled": true,
  "origin": "https://example.org",
  "hostId": "desk",
  "installation": "D:\\Tools\\Ilson",
  "grants": [{
    "label": "Syntax check",
    "connection": "11111111-1111-4111-8111-111111111111",
    "workerAgent": "author",
    "mode": "mcp",
    "verifyMode": "required",
    "verifierConnection": "22222222-2222-4222-8222-222222222222",
    "verifierAgent": "review",
    "source": {"root": "D:\\Work\\demo", "files": ["index.js"]},
    "requiredCheckIds": ["syntax"],
    "checks": [{
      "checkId": "syntax",
      "check": {"program": "node-check", "args": [], "cwd": ".", "track": ["index.js"], "timeoutSeconds": 30},
      "build": null
    }]
  }]
}
'@ | node host/work-register.mjs $HostDir
```

Registration replaces the entire configuration. Include all grants you want to keep. The command checks active grants and generations, then issues random references. Registering identical settings on the same device preserves the references. Use the matching `grantRef` and `specRef` from the public registration when assigning work. Restart the host to sync. Register again after changes to device credentials, server (also when the server on this PC moved to another port), Ilson home, installation or Node. The default executable is the Node used to register. To select another approved Node, set the top-level `executable` to its absolute path.

- For `required`, list at least one required check and allow enough checks. For `optional`, keep the verifier and specification with an empty `requiredCheckIds`. Only required checks run by default. Set `runOptional: true` on the grant to include optional checks. For `none`, omit verifier and check settings. File results always require `source`.
- List 1–256 relative paths in `source.files`. Links, duplicate names and ambiguous paths are rejected. Limits are 16 MiB per file, 64 MiB total and 512 KiB for the manifest. Changes to originals or copies suspend confirmation. Required coverage must be established by Ilson.
- Every check needs `check.track`: 1–16 distinct relative input paths. Use either `program` with `args`, or `shell` with `script`, not both. Defaults are working directory `.`, empty arguments and outputs, a 600-second timeout and no build. A build also needs 1–16 paths in each of `build.track` and `build.produces`; track its outputs in the check. Arguments, scripts, local paths, raw logs and files stay on the PC.
- To manage copies without Ilson, register with `grants: []`, then add a `copies` array after assignment. Each entry needs the exact `runId`, `attemptId`, `deadlineAt` (Unix milliseconds) and `source`. File requests omit the project directory and deadline. Obtain these from the assignment. Text-only work without Ilson needs no host registration.

## Connect managed PC work to the Ilson Pi SDK

Use the updated Ilson router and Madang PC host together. Add an entry like this to the `grants` array above. Select its `grantRef` on a `console_pc` assignment to open an Ilson session. The PC profile identifies the target and model selection. This path never falls back to the local Pi CLI or another local model. Ordinary Dot assignments keep their usual behavior.

```json
{
  "label": "Review",
  "connection": "11111111-1111-4111-8111-111111111111",
  "workerAgent": "reader",
  "mode": "pi_bridge",
  "verifyMode": "none",
  "source": {"root": "D:\\Work\\demo", "files": ["index.js"]},
  "bridge": {
    "providerId": "runner",
    "modelId": "openai/gpt-6.2-astra",
    "effort": "high",
    "exchanges": [
      {"connection": "22222222-2222-4222-8222-222222222222", "agent": "peer", "root": "D:\\Exchange\\attempt1"}
    ]
  }
}
```

- Give the worker read-only access to the same project. Use a separate connection for the exchange, distinct from the worker and verifier. Grant only read and write access to a different empty folder for each attempt. Keep the private Madang and Ilson records outside worker access.
- **The dedicated exchange grant ends permanently when its attempt ends.** To support resume, provision separate grants in attempt order in `exchanges` at registration. Keep spent entries in their original positions. Resume requires approval and budget reconciliation. This step leaves the worker grant and connector connections intact.
- Provide a separate model runner. It reads Ilson's `turn-N.json` and writes `reply-N.json` once for the matching request ID. Check `requestedModel` and `requestedProfile` on every turn and send the accepted values in `acceptedModel` and `acceptedProfile`. A mismatch stops the turn. Acknowledgment cannot independently prove which model ran.
- Put public notes alongside tool calls in `progress`. Ilson offers only `pc_read`, `pc_glob` and `pc_grep`. Changes follow Madang's existing proposal and approval policy. The final `reply` is a JSON string in the requested format. Format repairs consume the remaining follow-up allowance.
- A `candidate` is a proposed reply. File verification and lead acceptance remain separate. Configure the verifier above for checks. An interrupted or ambiguous delivery stays `uncertain` without an automatic restart.

## Resume, replacement and settlement

```powershell
node host/work-register.mjs $HostDir status
```

`copyProblem` says why a file copy could not be made, for example `source_file_missing` or `submission_copy_limit_exceeded` (too large). Put the file right, and the host makes the copy on a later sync.

If the status includes `prior`, independently verify the previous execution, external effects and isolation of its privileges. Copy the exact `runId`, `attemptId`, `previousAttemptId` and `decisionRef` into an entry of the top-level `approvals` array. Set `terminationConfirmed`, `authorityIsolated` and `externalEffectsResolved` according to your findings. The last two must be true. Ordinary MCP resumes and replacements also require confirmed termination. Explicit uncertain resumes are subject to separate restrictions. Replace a permanently stopped grant with a different worker identity. Ilson verifies termination and drainage. A restart of its router voids that, and the host asks for it again. Child and fork bindings are unsupported.

**Restart the PC host whenever approvals change.** Stop the host, pipe the complete updated configuration to `node host/work-register.mjs $HostDir`, then restart it. On the next sync the host compares the previous attempt with current local state. Verify that the corresponding `prior` disappears from status.

Keep the `rooms` folder in the host data directory intact until registration, checks and settlement finish. It contains copies, request IDs, reservations and locks. The copy directory must be outside the worker and verifier roots and cannot contain either root. After an interruption restart using the same registration. If a verifier detaches, the host requests cancellation. An earlier server acceptance stands and local settlement may remain incomplete. Avoid starting a new check if the original grant or records cannot be reconciled. Sync removes settled copies after seven days by default. Set `retentionDays` to a value from 1 to 30 to adjust this period.

These checks cannot guarantee isolation from programs running under the same Windows account or prove Dot termination. Verify external effects independently.

## Disable managed work

Settle active assignments and pending acceptances first. Stop the host, run the command below, then restart. This disables the relay. Revoke Ilson grants and withdraw Madang assignments separately.

```powershell
'{"enabled":false}' | node host/work-register.mjs $HostDir
```
