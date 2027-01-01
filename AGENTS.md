# Working in this repository

New to Madang? Read [docs/for-agents.md](docs/for-agents.md) first: what it is and which page fits your task.

## Default division of work

- Always assign UI and UX design and implementation to Opus.
- Assign routine backend work to Opus High or Max. Reserve Astra for difficult backend problems. For features spanning both, agree on the interface first and verify the integrated flow together.

## Windows builds and checks

- Before every .NET command set `DOTNET_ADD_GLOBAL_TOOLS_TO_PATH=false` in the current process: `$env:DOTNET_ADD_GLOBAL_TOOLS_TO_PATH = 'false'` in PowerShell, `DOTNET_ADD_GLOBAL_TOOLS_TO_PATH: 'false'` in a Node child environment. This holds for builds, tests, packaging, deploys, one-off commands, temporary scripts and work under `exchange`.
- Keep the isolation: tests still use a fresh temporary `DOTNET_CLI_HOME`. A script that sets `DOTNET_CLI_HOME`, or clears and rebuilds the environment of a child process, sets `DOTNET_ADD_GLOBAL_TOOLS_TO_PATH` there too. Without it the SDK's first run adds `<DOTNET_CLI_HOME>\.dotnet\tools` to the Windows user PATH for good, and the entry stays after the temporary folder is gone.
- Never change a permanent Windows user or system environment variable, PATH included. Set what a task needs in its own process and its children only. Report leftover PATH entries; do not delete them.
- After changing how the SDK is started, run the real build and checks at least three times, each in a new temporary home. Read `[Environment]::GetEnvironmentVariable('Path', 'User')` before and after each run, and tell entries added by this work apart from changes made by other agents. Do not put the whole PATH in a public log.

## Release retention

- Keep a single root commit on local and remote main, and only the current Madang release and its tag. For a release, build one snapshot from the intended changes. Verify the previous remote head and use an explicit force-with-lease when replacing it.
- Check the repository's current visibility and leave it unchanged. For a public repository, download all release assets without signing in. For a private repository, download them with an authorized GitHub account.
- Before removing earlier Madang releases, release tags or local release packages, verify the full set of downloaded files against the local release files, including the checksum manifest. Verify each payload against the downloaded SHA-256 manifest. Stop cleanup on any mismatch or missing file.
- Keep other products and user settings out of cleanup. Verify that only the current version serves production traffic.
