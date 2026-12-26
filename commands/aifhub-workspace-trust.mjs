// Installed-project wrapper; runs with the consumer project's cwd.
import { normalizeWrapperArgs, runInstalledScript } from './run-installed-script.mjs';

const DESCRIPTION = 'Inspect native workspace agent configurations and evaluate or hand off read-only WorkspaceTrustGate admission policies.';

export function register(program) {
  program
    .command('aifhub-workspace-trust')
    .description(DESCRIPTION)
    .allowUnknownOption(true)
    .allowExcessArguments(true)
    .argument('[args...]')
    .action(async (args, command) => {
      await runInstalledScript('../scripts/workspace-trust-gate.mjs', normalizeWrapperArgs(args, command), import.meta.url);
    });
}
