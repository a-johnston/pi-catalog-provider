// Pi extension: one provider per server in <agent dir>/catalog-providers.json, with the models the
// server lists at /models. The list is fetched at startup and again whenever pi refreshes models,
// such as when /model opens.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { describeError, discover, parseConfig, type PiModel } from "./catalog.ts";

export default async function catalogProvider(pi: ExtensionAPI) {
  const path = join(getAgentDir(), "catalog-providers.json");
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  const servers = parseConfig(text, path);
  // pi's own rule: --offline (PI_OFFLINE) turns off model network access, startup included.
  const online = process.env.PI_OFFLINE === undefined;
  const unreachable: string[] = [];

  await Promise.all(
    servers.map(async (server) => {
      let models: PiModel[] = [];
      if (online) {
        try {
          models = await discover(server);
        } catch (error) {
          unreachable.push(`${server.id} (${describeError(error)})`);
        }
      }
      pi.registerProvider(server.id, {
        name: server.name,
        baseUrl: server.baseUrl,
        apiKey: server.apiKey,
        headers: server.headers,
        api: "openai-completions",
        models,
        async refreshModels(context) {
          if (context.allowNetwork) {
            try {
              models = await discover(server, context.signal);
            } catch {
              // Keep the last list while the server is away.
            }
          }
          return models;
        },
      });
    }),
  );

  if (unreachable.length > 0) {
    pi.on("session_start", (event, ctx) => {
      if (event.reason === "startup" && ctx.hasUI) {
        ctx.ui.notify(`No model list from ${unreachable.join(", ")}. Opening /model tries again.`, "warning");
      }
    });
  }
}
