import { Command } from "commander";
import { resolveWorkspaceRepositories } from "../utils/workspace-repositories.js";

export interface RepositoriesCommandOptions {
  json?: boolean;
}

export function registerRepositoriesCommand(program: Command): void {
  program
    .command("repositories")
    .alias("repos")
    .description("List repositories registered under the current Workspace")
    .option("--json", "Output machine-readable JSON")
    .action((options: RepositoriesCommandOptions) => {
      try {
        const root = process.cwd();
        const repositories = resolveWorkspaceRepositories(root);
        const seen = new Set<string>();
        for (const repository of repositories) {
          if (seen.has(repository.gitRoot))
            throw new Error(
              `multiple repository IDs resolve to ${repository.gitRoot}`,
            );
          seen.add(repository.gitRoot);
        }
        const result = repositories.map((repository) => ({
          id: repository.id,
          path: repository.path,
          type: repository.type ?? "unknown",
          role: repository.role ?? null,
          gitRoot: repository.gitRoot,
        }));
        if (options.json)
          console.log(
            JSON.stringify({ workspace: root, repositories: result }, null, 2),
          );
        else {
          console.log(`Workspace: ${root}`);
          for (const repository of result)
            console.log(
              `- ${repository.id} ${repository.path} [${repository.type}]`,
            );
        }
      } catch (error) {
        console.error(
          `Error: ${error instanceof Error ? error.message : String(error)}`,
        );
        process.exitCode = 2;
      }
    });
}
