import { sql } from "drizzle-orm";
import type { Database } from "@stash/db";
import { portableProjectFolder, projectInput } from "@stash/shared";
import { z } from "zod";
import { AppError } from "./index.js";
export const portableProject = projectInput
  .extend({
    id: z.string().uuid(),
    archivedAt: z.string().datetime().nullable().default(null),
    folders: z.array(portableProjectFolder).max(100).default([]),
  })
  .superRefine((project, ctx) => {
    const ids = new Set(project.folders.map((folder) => folder.id)),
      parents = new Map(project.folders.map((folder) => [folder.id, folder.parentId])),
      siblings = new Set<string>();
    if (ids.size !== project.folders.length)
      ctx.addIssue({ code: "custom", message: "Duplicate project folders." });
    for (const folder of project.folders) {
      if (folder.parentId && !ids.has(folder.parentId))
        ctx.addIssue({ code: "custom", message: "A project folder parent is missing." });
      const key = `${folder.parentId || "root"}:${folder.name.normalize("NFKC").replace(/\s+/gu, " ").trim().toLowerCase()}`;
      if (siblings.has(key))
        ctx.addIssue({ code: "custom", message: "Project folder names must be unique within a parent." });
      siblings.add(key);
      const seen = new Set([folder.id]);
      let parent = folder.parentId,
        depth = 1;
      while (parent) {
        if (seen.has(parent)) {
          ctx.addIssue({ code: "custom", message: "Project folders contain a cycle." });
          break;
        }
        seen.add(parent);
        depth++;
        parent = parents.get(parent) || null;
      }
      if (depth > 5)
        ctx.addIssue({ code: "custom", message: "Project folders are nested too deeply." });
    }
  });
export async function exportProjects(db: Database, userId: string) {
  const projects = (
    await db.execute(
      sql`select id as "actualId",coalesce(import_origin_id,id) as id,name,description,repository_url as "repositoryUrl",archived_at as "archivedAt" from projects where user_id=${userId} order by created_at,id`,
    )
  ).rows as Record<string, unknown>[];
  const folders = (
    await db.execute(
      sql`select id,project_id,parent_id,import_origin_id,name from project_folders where user_id=${userId} order by created_at,id`,
    )
  ).rows as Record<string, unknown>[];
  const portableId = (id: unknown) =>
      String(
        folders.find((folder) => folder.id === id)?.import_origin_id || id,
      ),
    byProject = new Map<string, Record<string, unknown>[]>();
  for (const folder of folders) {
    const list = byProject.get(String(folder.project_id)) || [];
    list.push(folder);
    byProject.set(String(folder.project_id), list);
  }
  return projects.map(({ actualId, ...project }) => ({
    ...project,
    archivedAt: project.archivedAt
      ? new Date(String(project.archivedAt)).toISOString()
      : null,
    folders: (byProject.get(String(actualId)) || []).map((folder) => ({
      id: portableId(folder.id),
      parentId: folder.parent_id ? portableId(folder.parent_id) : null,
      name: folder.name,
    })),
  }));
}
export async function restoreProjects(
  db: Database,
  userId: string,
  raw: unknown[],
) {
  const input = z.array(portableProject).max(100).parse(raw);
  return db.transaction(async (tx) => {
    const u = await tx.execute(
      sql`select id from users where id=${userId} and suspended_at is null for update`,
    );
    if (!u.rows.length) throw new AppError(403, "This account is unavailable.");
    const created: string[] = [];
    for (const p of input) {
      const known = await tx.execute(
        sql`select id from projects where user_id=${userId} and (id=${p.id} or import_origin_id=${p.id})`,
      );
      if (known.rows.length) continue;
      const count = await tx.execute(
        sql`select count(*)::int as n from projects where user_id=${userId}`,
      );
      if (Number(count.rows[0].n) >= 100)
        throw new AppError(409, "Your project limit has been reached.");
      await tx.execute(
        sql`insert into projects(user_id,import_origin_id,name,description,repository_url) values(${userId},${p.id},${p.name},${p.description},${p.repositoryUrl || null})`,
      );
      created.push(p.id);
    }
    for (const p of input) {
      const project = await tx.execute(
        sql`select id from projects where user_id=${userId} and (id=${p.id} or import_origin_id=${p.id})`,
      );
      if (!project.rows.length) continue;
      const projectId = String(project.rows[0].id);
      const existing = await tx.execute(
        sql`select id,import_origin_id from project_folders where user_id=${userId} and project_id=${projectId}`,
      );
      const resolved = new Map<string, string>();
      for (const row of existing.rows)
        resolved.set(String(row.import_origin_id || row.id), String(row.id));
      const remaining = [...p.folders];
      for (let pass = 0; remaining.length && pass <= p.folders.length; pass++) {
        for (let index = remaining.length - 1; index >= 0; index--) {
          const folder = remaining[index];
          if (resolved.has(folder.id)) {
            remaining.splice(index, 1);
            continue;
          }
          if (folder.parentId && !resolved.has(folder.parentId)) continue;
          const parentId = folder.parentId
            ? resolved.get(folder.parentId)!
            : null;
          const inserted = await tx.execute(
            sql`insert into project_folders(user_id,project_id,parent_id,import_origin_id,name,normalized_name) values(${userId},${projectId},${parentId},${folder.id},${folder.name},${folder.name.normalize("NFKC").replace(/\s+/gu, " ").trim().toLowerCase()}) returning id`,
          );
          resolved.set(folder.id, String(inserted.rows[0].id));
          remaining.splice(index, 1);
        }
      }
      if (remaining.length)
        throw new AppError(400, "Project folder parents are inconsistent.");
    }
    return created;
  });
}
export async function resolveImportedProject(
  db: Database,
  userId: string,
  id: string | null | undefined,
) {
  if (!id) return null;
  const r = await db.execute(
    sql`select id from projects where user_id=${userId} and (id=${id} or import_origin_id=${id})`,
  );
  if (!r.rows.length)
    throw new AppError(
      400,
      "This item references a project missing from the import.",
    );
  return String(r.rows[0].id);
}
export async function resolveImportedProjectFolder(
  db: Database,
  userId: string,
  projectId: string | null,
  folderId: string | null | undefined,
) {
  if (!folderId) return null;
  if (!projectId)
    throw new AppError(
      400,
      "This item references a project folder without a project.",
    );
  const r = await db.execute(
    sql`select id from project_folders where user_id=${userId} and project_id=${projectId} and (id=${folderId} or import_origin_id=${folderId})`,
  );
  if (!r.rows.length)
    throw new AppError(
      400,
      "This item references a project folder missing from the import.",
    );
  return String(r.rows[0].id);
}
export async function finishProjectRestore(
  db: Database,
  userId: string,
  raw: unknown[],
  created: string[],
) {
  const input = z.array(portableProject).max(100).parse(raw);
  for (const p of input)
    if (p.archivedAt && created.includes(p.id))
      await db.execute(
        sql`update projects set archived_at=${new Date(p.archivedAt)} where user_id=${userId} and import_origin_id=${p.id} and revision=1 and archived_at is null`,
      );
}
