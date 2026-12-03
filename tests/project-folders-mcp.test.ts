import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./helpers.js";
import { createApp } from "../apps/server/src/app.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createServer } from "node:net";
import { once } from "node:events";
async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as any).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}
const data = (result: any) => JSON.parse(result.content[0].text).data;

test("Project folder tools are scoped, readable and writable through MCP", async () => {
  const f = await fixture();
  let server: any;
  const clients: Client[] = [];
  try {
    const a = await f.signup(),
      b = await f.signup();
    await f.request("POST", "/api/auth/verify", {
      token: f.token("verify", a.email),
    });
    const write = (
        await f.request("POST", "/api/keys", { name: "Writer", scope: "write" }, a.cookie)
      ).json(),
      read = (
        await f.request("POST", "/api/keys", { name: "Reader", scope: "read" }, a.cookie)
      ).json();
    const project = (
      await f.request("POST", "/api/projects", { name: "MCP project" }, a.cookie)
    ).json().project;
    const port = await freePort(),
      endpoint = `http://127.0.0.1:${port}`;
    server = await createApp(f.db, {
      publicApiUrl: endpoint,
      mailer: { async send() {} },
    });
    await server.listen({ port, host: "127.0.0.1" });
    async function connect(token: string) {
      const client = new Client({ name: "stash-folder-test", version: "1.0.0" });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(`${endpoint}/mcp`), {
          requestInit: { headers: { Authorization: `Bearer ${token}` } },
        }),
      );
      clients.push(client);
      return client;
    }
    const writer = await connect(write.token),
      reader = await connect(read.token);
    assert.ok(
      (await reader.listTools()).tools.some((tool) => tool.name === "list_project_folders"),
    );
    assert.ok(
      !(await reader.listTools()).tools.some((tool) => tool.name === "create_project_folder"),
    );
    assert.ok(
      (await writer.listTools()).tools.some((tool) => tool.name === "move_item_to_folder"),
    );

    const ensured = data(
      await writer.callTool({
        name: "ensure_project_folder",
        arguments: { projectId: project.id, path: "Research/Clients/Acme" },
      }),
    );
    assert.equal(ensured.folder.name, "Acme");
    assert.equal(ensured.created, true);
    const again = data(
      await writer.callTool({
        name: "ensure_project_folder",
        arguments: { projectId: project.id, path: "Research/Clients/Acme" },
      }),
    );
    assert.equal(again.created, false);
    assert.equal(again.folder.id, ensured.folder.id);
    const parent = data(
      await writer.callTool({
        name: "create_project_folder",
        arguments: {
          projectId: project.id,
          name: "Empty",
          parentId: ensured.folder.id,
        },
      }),
    );
    assert.equal(parent.parentId, ensured.folder.id);

    const saved = data(
      await writer.callTool({
        name: "save_item",
        arguments: {
          projectId: project.id,
          projectFolderId: ensured.folder.id,
          kind: "note",
          title: "Agent research",
          body: "Saved through MCP",
        },
      }),
    ).item;
    assert.equal(saved.projectFolderId, ensured.folder.id);
    const nested = data(
      await writer.callTool({
        name: "list_items",
        arguments: {
          projectId: project.id,
          projectFolderId: ensured.folder.parentId,
          includeSubfolders: "true",
        },
      }),
    );
    assert.equal(nested.total, 1);
    const moved = data(
      await writer.callTool({
        name: "move_item_to_folder",
        arguments: { id: saved.id, revision: saved.revision, folderId: null },
      }),
    );
    assert.equal(moved.projectFolderId, null);
    const listed = data(
      await writer.callTool({
        name: "list_project_folders",
        arguments: { projectId: project.id },
      }),
    );
    assert.equal(listed.items.length, 4);
    const updated = data(
      await writer.callTool({
        name: "update_project_folder",
        arguments: {
          id: parent.id,
          revision: parent.revision,
          name: "Empty notes",
        },
      }),
    );
    assert.equal(updated.name, "Empty notes");
    const deleted = data(
      await writer.callTool({
        name: "delete_project_folder",
        arguments: { id: updated.id, revision: updated.revision },
      }),
    );
    assert.equal(deleted.deleted, true);
    const foreign = await writer.callTool({
      name: "list_project_folders",
      arguments: { projectId: project.id },
    });
    assert.equal(foreign.isError, undefined);
    const foreignRead = await reader.callTool({
      name: "list_project_folders",
      arguments: { projectId: project.id },
    });
    assert.equal(foreignRead.isError, undefined);

    const bProject = (
      await f.request("POST", "/api/projects", { name: "Other" }, b.cookie)
    ).json().project;
    const denied = await reader.callTool({
      name: "list_project_folders",
      arguments: { projectId: bProject.id },
    });
    assert.equal(denied.isError, true);
  } finally {
    for (const client of clients) await client.close().catch(() => {});
    if (server) await server.close();
    await f.close();
  }
});
