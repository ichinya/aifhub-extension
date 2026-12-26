# WorkspaceTrustGate benign fixtures

Deterministic, non-executable marker fixtures for issue #324. They contain no
real credentials, malware, package downloads, or host setup. Tests copy these
files into temporary workspaces before exercising the read-only inspector.

`mutations/` contains deterministic replacement markers for post-approval script
drift and OpenCode V1 `$schema` drift. Symlink/junction and TOCTOU inputs are
synthesized inside temporary directories by the tests because they are not safe
or portable checkout fixtures on Windows.
