// Explicit release acceptance using synthetic content and disposable verified accounts.
import { chromium, expect, type BrowserContext } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { randomBytes, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

if (process.env.STASH_HOSTED_ACCEPTANCE !== "true")
  throw Error("Explicit hosted acceptance flag required");
const web = "https://stash.kasitek.co.za",
  api = "https://api.stash.kasitek.co.za",
  headers = { origin: web },
  password = randomBytes(24).toString("base64url"),
  label = randomUUID().slice(0, 12),
  privateEnv = JSON.parse(
    execFileSync("railway", ["variable", "list", "--service", "stash-api", "--json"], {
      encoding: "utf8",
    }),
  ),
  browser = await chromium.launch(),
  contexts: BrowserContext[] = [],
  accounts: { context: BrowserContext; id: string }[] = [],
  clients: Client[] = [],
  report: Record<string, unknown> = {
    checkedAt: new Date().toISOString(),
    fixture: "Synthetic project folders and labelled Resend test recipients",
    passed: false,
  };
let stage = "signup";

async function json(response: any, status = 200) {
  if (response.status() !== status) {
    report.httpStatus = response.status();
    report.expectedStatus = status;
    report.responseBody = (await response.text()).slice(0, 500);
  }
  expect(response.status()).toBe(status);
  return response.json();
}
async function signup(suffix: string) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    acceptDownloads: true,
  });
  contexts.push(context);
  const localPart = `delivered+stash-folders-${label}-${suffix}`;
  if (localPart.length > 64)
    throw new Error("Synthetic recipient local part exceeds the email limit.");
  const email = `${localPart}@resend.dev`;
  stage = "signup-create";
  const created = await json(
    await context.request.post(`${web}/api/auth/signup`, {
      headers,
      data: { name: "Project folder acceptance", email, password },
    }),
    201,
  );
  accounts.push({ context, id: created.user.id });
  let token: string | undefined;
  for (let attempt = 0; attempt < 20 && !token; attempt++) {
    stage = "signup-list-verification-emails";
    const messages = await fetch("https://api.resend.com/emails", {
      headers: { authorization: `Bearer ${privateEnv.RESEND_API_KEY}` },
    });
    if (!messages.ok) report.emailReadHttpStatus = messages.status;
    expect(messages.ok).toBe(true);
    const list = (await messages.json()) as any;
    const match = list.data?.find(
      (message: any) =>
        message.to?.includes(email) &&
        message.subject === "Verify your Stash email",
    );
    if (match) {
      stage = "signup-read-verification-email";
      const response = await fetch(`https://api.resend.com/emails/${match.id}`, {
        headers: { authorization: `Bearer ${privateEnv.RESEND_API_KEY}` },
      });
      if (!response.ok) report.emailReadHttpStatus = response.status;
      expect(response.ok).toBe(true);
      const mail = (await response.json()) as any;
      token = mail.text?.match(/[?&]verify=([A-Za-z0-9_-]+)/)?.[1];
    }
    if (!token) await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  stage = "signup-find-verification-token";
  expect(token).toBeTruthy();
  stage = "signup-verify";
  await json(
    await context.request.post(`${web}/api/auth/verify`, {
      headers,
      data: { token },
    }),
  );
  return context;
}
async function connect(context: BrowserContext, scope: "read" | "write") {
  const key = await json(
    await context.request.post(`${web}/api/keys`, {
      headers,
      data: { name: "Synthetic project folder acceptance", scope },
    }),
  );
  const client = new Client({ name: "stash-project-folders-acceptance", version: "1" });
  clients.push(client);
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${api}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${key.token}` } },
    }),
  );
  return client;
}
async function call(client: Client, name: string, args: Record<string, unknown>) {
  return client.callTool({ name, arguments: args });
}
async function ok(client: Client, name: string, args: Record<string, unknown>) {
  const result = await call(client, name, args);
  expect(result.isError).not.toBe(true);
  return JSON.parse((result.content as any)[0].text).data;
}

try {
  const owner = await signup("owner"),
    other = await signup("restore"),
    page = await owner.newPage();
  await mkdir("docs/evidence/projects", { recursive: true });

  stage = "project-and-nested-folders";
  const project = (
    await json(
      await owner.request.post(`${web}/api/projects`, {
        headers,
        data: { name: `Folder acceptance ${label}` },
      }),
    )
  ).project;
  const research = (
    await json(
      await owner.request.post(`${web}/api/projects/${project.id}/folders`, {
        headers,
        data: { name: "Research" },
      }),
    )
  );
  const sources = (
    await json(
      await owner.request.post(`${web}/api/projects/${project.id}/folders`, {
        headers,
        data: { name: "Sources", parentId: research.id },
      }),
    )
  );
  expect(
    (
      await owner.request.post(`${web}/api/projects/${project.id}/folders`, {
        headers,
        data: { name: "  research " },
      })
    ).status(),
  ).toBe(409);
  const apiNote = (
    await json(
      await owner.request.post(`${web}/api/items`, {
        headers,
        data: {
          kind: "note",
          title: "Hosted folder note",
          body: "Saved in a nested project folder.",
          projectId: project.id,
          projectFolderId: sources.id,
        },
      }),
    )
  ).item;
  const rootNote = (
    await json(
      await owner.request.post(`${web}/api/items`, {
        headers,
        data: {
          kind: "note",
          title: "Dragged hosted note",
          body: "Drag this into a project folder.",
          projectId: project.id,
        },
      }),
    )
  ).item;
  const nested = await json(
    await owner.request.get(
      `${web}/api/items?projectId=${project.id}&projectFolderId=${research.id}&includeSubfolders=true`,
    ),
  );
  expect(nested.total).toBe(1);
  const direct = await json(
    await owner.request.get(
      `${web}/api/items?projectId=${project.id}&projectFolderId=${research.id}`,
    ),
  );
  expect(direct.total).toBe(0);
  report.apiNestedFoldersAndItemMembership = true;

  stage = "mcp-folder-tools";
  const writer = await connect(owner, "write"),
    reader = await connect(owner, "read");
  for (const name of [
    "create_project_folder",
    "ensure_project_folder",
    "update_project_folder",
    "delete_project_folder",
    "move_item_to_folder",
  ]) {
    expect((await writer.listTools()).tools.some((tool) => tool.name === name)).toBe(true);
    expect((await reader.listTools()).tools.some((tool) => tool.name === name)).toBe(false);
  }
  const ensured = await ok(writer, "ensure_project_folder", {
    projectId: project.id,
    path: "Research/Clients/Acme",
  });
  expect(ensured.created).toBe(true);
  const ensuredAgain = await ok(writer, "ensure_project_folder", {
    projectId: project.id,
    path: " research / clients / acme ",
  });
  expect(ensuredAgain.created).toBe(false);
  expect(ensuredAgain.folder.id).toBe(ensured.folder.id);
  const mcpNote = (
    await ok(writer, "save_item", {
      projectId: project.id,
      projectFolderId: ensured.folder.id,
      kind: "note",
      title: "MCP folder note",
      body: "Saved through the hosted MCP folder tools.",
      requestId: randomUUID(),
    })
  ).item;
  expect(mcpNote.projectFolderId).toBe(ensured.folder.id);
  expect(
    (
      await ok(reader, "list_items", {
        projectId: project.id,
        projectFolderId: research.id,
        includeSubfolders: true,
      })
    ).total,
  ).toBe(2);
  const movedMcp = await ok(writer, "move_item_to_folder", {
    id: mcpNote.id,
    revision: mcpNote.revision,
    folderId: null,
  });
  expect(movedMcp.projectFolderId).toBe(null);
  expect((await ok(reader, "list_project_folders", { projectId: project.id })).items.length).toBe(4);
  report.mcpFolderToolsAndScopes = true;

  stage = "desktop-drag-and-mobile";
  await page.goto(`${web}/projects/${project.id}`);
  await expect(page.getByRole("heading", { name: `Folder acceptance ${label}`, exact: true })).toBeVisible();
  await page.getByRole("button", { name: "New folder", exact: true }).click();
  await page.getByLabel("Folder name", { exact: true }).fill("Hosted drop");
  await page.getByRole("button", { name: "Create folder", exact: true }).click();
  const dropFolder = page.locator(".project-folder-row", { hasText: "Hosted drop" });
  await expect(dropFolder).toBeVisible();
  const dragRow = page.locator(".project-item-row", { hasText: "Dragged hosted note" });
  await expect(dragRow).toBeVisible();
  await dragRow.locator(".project-item-drag").dragTo(dropFolder);
  await expect(dropFolder).toContainText("1 item");
  await dropFolder.locator(".project-folder-link").click();
  await expect(page.locator(".project-breadcrumb")).toContainText("Hosted drop");
  await expect(page.locator(".project-item-row", { hasText: "Dragged hosted note" })).toBeVisible();
  await expect(
    page.locator(".project-item-row", { hasText: "Hosted folder note" }),
  ).not.toBeVisible();
  await page.screenshot({
    path: "docs/evidence/projects/hosted-folders-1440.png",
    fullPage: true,
  });
  expect(
    (await new AxeBuilder({ page }).include(".project-folders").analyze()).violations,
  ).toEqual([]);
  await page.getByLabel("Folder for Dragged hosted note").selectOption({ label: "Project root" });
  await expect(page.locator(".project-empty")).toContainText("This folder is empty");
  await page.setViewportSize({ width: 375, height: 1000 });
  await page.goto(`${web}/projects/${project.id}`);
  await expect(page.locator(".project-folder-row", { hasText: "Hosted drop" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({
    path: "docs/evidence/projects/hosted-folders-375.png",
    fullPage: true,
  });
  report.desktopDragMobileLayoutAndAccessibility = true;

  stage = "json-v5-import-isolation";
  const exported = await json(await owner.request.get(`${web}/api/items/export`));
  expect(exported.version).toBe(5);
  const exportedProject = exported.projects.find((row: any) => row.id === project.id);
  expect(exportedProject.folders.length).toBe(5);
  expect(exported.items.find((row: any) => row.id === apiNote.id).projectFolderId).toBe(sources.id);
  expect((await other.request.get(`${web}/api/projects/${project.id}`)).status()).toBe(404);
  const foreign = await connect(other, "write");
  expect((await call(foreign, "list_project_folders", { projectId: project.id })).isError).toBe(true);
  const imported = await json(
    await other.request.post(`${web}/api/items/import`, {
      headers,
      data: { format: "json", content: JSON.stringify(exported) },
    }),
  );
  expect(imported.saved).toBe(3);
  const restoredProject = (
    await json(await other.request.get(`${web}/api/projects`))
  ).items.find((row: any) => row.name === `Folder acceptance ${label}`);
  const restoredFolders = await json(
    await other.request.get(`${web}/api/projects/${restoredProject.id}/folders`),
  );
  expect(restoredFolders.items.length).toBe(5);
  const restoredChild = restoredFolders.items.find((row: any) => row.name === "Sources");
  const restoredItem = (
    await json(await other.request.get(`${web}/api/items?projectId=${restoredProject.id}`))
  ).items.find((row: any) => row.title === "Hosted folder note");
  expect(restoredItem.projectFolderId).toBe(restoredChild.id);
  report.jsonV5FoldersRoundtripAndIsolation = true;
  report.passed = true;
} catch (error) {
  report.failedStage = stage;
  report.errorType = (error as Error).name;
  report.errorMessage = (error as Error).message.slice(0, 500);
  process.exitCode = 1;
} finally {
  for (const client of clients) await client.close().catch(() => {});
  const removed = await Promise.all(
    accounts.map(async ({ context }) => {
      try {
        return (
          (
            await context.request.delete(`${web}/api/me`, {
              headers,
              data: { password, confirmation: "DELETE" },
            })
          ).status() === 200
        );
      } catch {
        return false;
      }
    }),
  );
  report.disposableAccountsDeleted =
    removed.length === accounts.length && removed.every(Boolean);
  report.accountIdsForCleanup = accounts.map((account) => account.id);
  if (!report.disposableAccountsDeleted) {
    report.passed = false;
    process.exitCode = 1;
  }
  for (const context of contexts) await context.close();
  await browser.close();
  await mkdir("docs/evidence/projects", { recursive: true });
  await writeFile(
    "docs/evidence/projects/hosted-project-folders.json",
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(JSON.stringify(report));
}
