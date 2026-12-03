import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./helpers.js";
import { createBackupExport } from "../apps/server/src/backup-export.js";
import { openBackup } from "../apps/web/lib/backups/archive.js";

async function collect(stream: NodeJS.ReadableStream) {
  const chunks: Buffer[] = [];
  for await (const chunk of stream as AsyncIterable<Buffer>) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

async function project(f: Awaited<ReturnType<typeof fixture>>, cookie: string, name: string) {
  const response = await f.request("POST", "/api/projects", { name }, cookie);
  assert.equal(response.statusCode, 200, response.body);
  return response.json().project;
}
async function folder(
  f: Awaited<ReturnType<typeof fixture>>,
  cookie: string,
  projectId: string,
  name: string,
  parentId?: string | null,
) {
  return f.request(
    "POST",
    `/api/projects/${projectId}/folders`,
    { name, parentId },
    cookie,
  );
}

test("Project folders nest, isolate items and move them without touching the library", async () => {
  const f = await fixture();
  try {
    const a = await f.signup(),
      b = await f.signup();
    const p = await project(f, a.cookie, "Apollo"),
      other = await project(f, a.cookie, "Other project");
    const research = await folder(f, a.cookie, p.id, "Research");
    assert.equal(research.statusCode, 200, research.body);
    const researchFolder = research.json();
    const sources = await folder(f, a.cookie, p.id, "Sources", researchFolder.id);
    assert.equal(sources.statusCode, 200, sources.body);
    const sourcesFolder = sources.json();
    assert.equal(sourcesFolder.parentId, researchFolder.id);
    assert.equal(
      (await folder(f, a.cookie, p.id, "  research ")).statusCode,
      409,
    );
    assert.equal(
      (await folder(f, a.cookie, p.id, "Sources", null)).statusCode,
      200,
    );
    assert.equal((await folder(f, a.cookie, other.id, "Research")).statusCode, 200);

    const tree = await f.request(
      "GET",
      `/api/projects/${p.id}/folders`,
      undefined,
      a.cookie,
    );
    assert.equal(tree.statusCode, 200, tree.body);
    assert.equal(tree.json().items.length, 3);
    assert.equal(
      (await f.request("GET", `/api/projects/${p.id}/folders`, undefined, b.cookie))
        .statusCode,
      404,
    );

    const saved = await f.request(
      "POST",
      "/api/items",
      {
        kind: "note",
        title: "Primary source",
        body: "Saved inside the project",
        projectId: p.id,
        projectFolderId: sourcesFolder.id,
      },
      a.cookie,
    );
    assert.equal(saved.statusCode, 200, saved.body);
    let item = saved.json().item;
    assert.equal(item.projectFolderId, sourcesFolder.id);
    assert.equal(
      (
        await f.request(
          "POST",
          "/api/items",
          {
            kind: "note",
            body: "Wrong workspace",
            projectFolderId: sourcesFolder.id,
          },
          a.cookie,
        )
      ).statusCode,
      400,
    );
    const otherFolder = (
      await f.request("GET", `/api/projects/${other.id}/folders`, undefined, a.cookie)
    ).json().items[0];
    assert.equal(
      (
        await f.request(
          "POST",
          "/api/items",
          {
            kind: "note",
            body: "Wrong project folder",
            projectId: p.id,
            projectFolderId: otherFolder.id,
          },
          a.cookie,
        )
      ).statusCode,
      404,
    );

    const direct = await f.request(
      "GET",
      `/api/items?projectId=${p.id}&projectFolderId=${researchFolder.id}`,
      undefined,
      a.cookie,
    );
    assert.equal(direct.json().total, 0);
    const nested = await f.request(
      "GET",
      `/api/items?projectId=${p.id}&projectFolderId=${researchFolder.id}&includeSubfolders=true`,
      undefined,
      a.cookie,
    );
    assert.equal(nested.json().total, 1);
    const child = await f.request(
      "GET",
      `/api/items?projectId=${p.id}&projectFolderId=${sourcesFolder.id}`,
      undefined,
      a.cookie,
    );
    assert.equal(child.json().total, 1);

    const moved = await f.request(
      "POST",
      `/api/items/${item.id}/move-folder`,
      { revision: item.revision, folderId: null },
      a.cookie,
    );
    assert.equal(moved.statusCode, 200, moved.body);
    item = moved.json().item;
    assert.equal(item.projectFolderId, null);
    assert.equal(
      (
        await f.request(
          "GET",
          `/api/items?projectId=${p.id}&projectFolderId=${sourcesFolder.id}`,
          undefined,
          a.cookie,
        )
      ).json().total,
      0,
    );
    const manual = await f.request(
      "PATCH",
      `/api/items/${item.id}`,
      { revision: item.revision, projectFolderId: sourcesFolder.id },
      a.cookie,
    );
    assert.equal(manual.statusCode, 200, manual.body);
    item = manual.json().item;
    assert.equal(item.projectFolderId, sourcesFolder.id);
    assert.equal(
      (
        await f.request(
          "POST",
          `/api/items/${item.id}/move-folder`,
          { revision: item.revision - 1, folderId: null },
          a.cookie,
        )
      ).statusCode,
      409,
    );
    assert.equal(
      (
        await f.request(
          "PATCH",
          `/api/project-folders/${researchFolder.id}`,
          { revision: researchFolder.revision, parentId: sourcesFolder.id },
          a.cookie,
        )
      ).statusCode,
      409,
    );

    const deep = [sourcesFolder];
    for (let level = 3; level <= 5; level++) {
      const created = await folder(
        f,
        a.cookie,
        p.id,
        `Level ${level}`,
        deep.at(-1)!.id,
      );
      assert.equal(created.statusCode, 200, created.body);
      deep.push(created.json());
    }
    assert.equal(
      (
        await folder(f, a.cookie, p.id, "Level 6", deep.at(-1)!.id)
      ).statusCode,
      400,
    );

    const deleted = await f.request(
      "DELETE",
      `/api/project-folders/${sourcesFolder.id}`,
      { revision: 1 },
      a.cookie,
    );
    assert.equal(deleted.statusCode, 200, deleted.body);
    const promoted = (
      await f.request("GET", `/api/items/${item.id}`, undefined, a.cookie)
    ).json().item;
    assert.equal(promoted.projectFolderId, researchFolder.id);
    const after = await f.request(
      "GET",
      `/api/projects/${p.id}/folders`,
      undefined,
      a.cookie,
    );
    assert.ok(after.json().items.some((row: any) => row.name === "Level 3"));
    assert.ok(!after.json().items.some((row: any) => row.id === sourcesFolder.id));

    const update = await f.request(
      "PATCH",
      `/api/project-folders/${researchFolder.id}`,
      { revision: 1, name: "Desk research" },
      a.cookie,
    );
    assert.equal(update.statusCode, 200, update.body);
    assert.equal(update.json().folder.name, "Desk research");
    assert.equal(
      (
        await f.request(
          "PATCH",
          `/api/project-folders/${researchFolder.id}`,
          { revision: 1, name: "Stale" },
          a.cookie,
        )
      ).statusCode,
      409,
    );
    assert.equal(
      (
        await f.request(
          "PATCH",
          `/api/project-folders/${researchFolder.id}`,
          { revision: update.json().folder.revision, name: "Private" },
          b.cookie,
        )
      ).statusCode,
      404,
    );

    const current = (
      await f.request("GET", `/api/projects/${p.id}`, undefined, a.cookie)
    ).json().project;
    await f.request(
      "PATCH",
      `/api/projects/${p.id}`,
      { revision: current.revision, archived: true },
      a.cookie,
    );
    assert.equal(
      (await folder(f, a.cookie, p.id, "Archived folder")).statusCode,
      409,
    );
    assert.equal(
      (
        await f.request(
          "POST",
          `/api/items/${item.id}/move-folder`,
          { revision: promoted.revision, folderId: null },
          a.cookie,
        )
      ).statusCode,
      409,
    );
  } finally {
    await f.close();
  }
});

test("Project folders survive JSON exports, imports and full backups", async () => {
  const f = await fixture();
  try {
    const a = await f.signup(),
      b = await f.signup();
    const p = await project(f, a.cookie, "Portable project");
    const parent = (
      await folder(f, a.cookie, p.id, "Research")
    ).json();
    const child = (
      await folder(f, a.cookie, p.id, "Sources", parent.id)
    ).json();
    await folder(f, a.cookie, p.id, "Empty folder");
    const saved = await f.request(
      "POST",
      "/api/items",
      {
        kind: "note",
        title: "Portable source",
        body: "Keeps its folder",
        projectId: p.id,
        projectFolderId: child.id,
      },
      a.cookie,
    );
    assert.equal(saved.statusCode, 200, saved.body);

    const exported = await f.request(
      "GET",
      "/api/items/export",
      undefined,
      a.cookie,
    );
    assert.equal(exported.statusCode, 200, exported.body);
    const document = exported.json();
    assert.equal(document.version, 5);
    assert.equal(document.projects[0].folders.length, 3);
    assert.equal(document.items[0].projectFolderId, child.id);

    const input = { format: "json", content: JSON.stringify(document) };
    const preview = await f.request(
      "POST",
      "/api/items/import/preview",
      input,
      b.cookie,
    );
    assert.equal(preview.statusCode, 200, preview.body);
    const imported = await f.request("POST", "/api/items/import", input, b.cookie);
    assert.equal(imported.statusCode, 200, imported.body);
    assert.equal(imported.json().saved, 1);
    const targetProject = (
      await f.request("GET", "/api/projects", undefined, b.cookie)
    ).json().items[0];
    const targetFolders = (
      await f.request(
        "GET",
        `/api/projects/${targetProject.id}/folders`,
        undefined,
        b.cookie,
      )
    ).json().items;
    assert.equal(targetFolders.length, 3);
    assert.ok(targetFolders.some((row: any) => row.name === "Empty folder"));
    const targetChild = targetFolders.find((row: any) => row.name === "Sources")!;
    const targetParent = targetFolders.find((row: any) => row.name === "Research")!;
    assert.equal(targetChild.parentId, targetParent.id);
    const targetItem = (
      await f.request(
        "GET",
        `/api/items?projectId=${targetProject.id}`,
        undefined,
        b.cookie,
      )
    ).json().items[0];
    assert.equal(targetItem.projectFolderId, targetChild.id);

    const backup = await openBackup(
      new Blob([await collect((await createBackupExport(f.db, a.user.id, undefined)).stream)]),
    );
    try {
      assert.equal(backup.manifest.version, 5);
      assert.equal(backup.manifest.projects[0].folders.length, 3);
      const record = await backup.readItem(backup.manifest.items[0].id);
      assert.equal(record.item.projectFolderId, child.id);
    } finally {
      await backup.close();
    }
  } finally {
    await f.close();
  }
});
