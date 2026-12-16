# Security policy

## Supported versions

Security fixes are applied to the latest release on the default branch.

## Threat model

CrateLab is a local studio app:

- The background hub listens on `127.0.0.1:47891` only. It is not designed to
  be exposed to a network interface and has no remote authentication.
- The MCP server communicates over stdio with the local hub and does not open
  a network port of its own.
- Audio capture uses PipeWire/PulseAudio monitor sources. Captured audio stays
  on the local machine unless you explicitly export it.
- The app can read user-selected sample files and write WAV renders to the
  local renders directory.
- No Spotify session tokens, cookies or credentials are stored by CrateLab.

Do not forward, reverse-proxy or bind the hub to a public interface. If you run
CrateLab on a shared machine, treat every local process as able to send agent
commands to the hub.

## Reporting a vulnerability

Please do not open a public issue for a vulnerability. Report it privately to
the maintainer through GitHub security advisories on
[`JAGUARAVI/cratelab-spicetify`](https://github.com/JAGUARAVI/cratelab-spicetify/security/advisories/new),
including:

- a description of the issue and affected version;
- reproduction steps or a proof of concept;
- the potential impact;
- any suggested fix.

You should receive a response within seven days. Please allow time for a fix
before public disclosure.
