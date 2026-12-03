import { sql } from "drizzle-orm";
import type { z } from "zod";
import type { Database } from "@stash/db";
import {
  PROJECT_FOLDER_LIMITS,
  normalizeProjectFolderName,
  projectFolderDelete,
  projectFolderInput,
  projectFolderMove,
  projectFolderPath,
  projectFolderUpdate,
} from "@stash/shared";
import { AppError } from "./index.js";
import { requireProject } from "./projects.js";

const folderColumns = sql`f.id,f.project_id as "projectId",f.parent_id as "parentId",f.name,f.revision,f.created_at as "createdAt",f.updated_at as "updatedAt",(select count(*)::int from resources r where r.user_id=f.user_id and r.project_folder_id=f.id and r.deleted_at is null) as "itemCount",(select count(*)::int from resources r where r.user_id=f.user_id and r.project_id=f.project_id and r.deleted_at is null and r.project_folder_id in(with recursive descendants(id) as(select f.id union all select c.id from project_folders c join descendants d on c.parent_id=d.id where c.user_id=f.user_id and c.project_id=f.project_id) select id from descendants)) as "totalItemCount"`;

function duplicateFolder(error: unknown): never {
  const code =
    (error as { code?: string; cause?: { code?: string } }).code ||
    (error as { cause?: { code?: string } }).cause?.code;
  if (code === "23505")
    throw new AppError(409, "A folder with this name already exists here.");
  throw error;
}

export async function validateProjectFolder(
  db: Database,
  userId: string,
  projectId: string,
  folderId: string | null | undefined,
) {
  if (!folderId) return null;
  const result = await db.execute(
    sql`select id from project_folders where id=${folderId} and user_id=${userId} and project_id=${projectId}`,
  );
  if (!result.rows.length)
    throw new AppError(404, "Project folder not found.");
  return String(result.rows[0].id);
}

export function projectFolderService(db: Database, userId: string) {
  async function active(tx: Database) {
    const result = await tx.execute(
      sql`select id from users where id=${userId} and suspended_at is null for update`,
    );
    if (!result.rows.length) throw new AppError(403, "This account is unavailable.");
  }
  async function get(id: string) {
    const result = await db.execute(
      sql`select ${folderColumns} from project_folders f where f.id=${id} and f.user_id=${userId}`,
    );
    if (!result.rows.length) throw new AppError(404, "Project folder not found.");
    return result.rows[0];
  }
  async function depth(tx: Database, projectId: string, folderId: string | null) {
    if (!folderId) return 0;
    const result = await tx.execute(
      sql`with recursive ancestors(id,parent_id,level) as(
        select id,parent_id,1 from project_folders where id=${folderId} and user_id=${userId} and project_id=${projectId}
        union all
        select f.id,f.parent_id,a.level+1 from project_folders f join ancestors a on f.id=a.parent_id where f.user_id=${userId} and f.project_id=${projectId}
      ) select max(level)::int as depth from ancestors`,
    );
    if (!result.rows.length || result.rows[0].depth === null)
      throw new AppError(404, "Project folder not found.");
    return Number(result.rows[0].depth);
  }
  async function subtreeHeight(tx: Database, projectId: string, folderId: string) {
    const result = await tx.execute(
      sql`with recursive descendants(id,level) as(
        select id,1 from project_folders where id=${folderId} and user_id=${userId} and project_id=${projectId}
        union all
        select f.id,d.level+1 from project_folders f join descendants d on f.parent_id=d.id where f.user_id=${userId} and f.project_id=${projectId}
      ) select max(level)::int as height from descendants`,
    );
    return Number(result.rows[0]?.height || 0);
  }
  async function assertSibling(
    tx: Database,
    projectId: string,
    parentId: string | null,
    normalizedName: string,
    exceptId?: string,
  ) {
    const result = await tx.execute(
      sql`select id from project_folders where user_id=${userId} and project_id=${projectId} and normalized_name=${normalizedName} and parent_id is not distinct from ${parentId} and (${exceptId || null}::uuid is null or id<>${exceptId || null}::uuid) limit 1`,
    );
    if (result.rows.length)
      throw new AppError(409, "A folder with this name already exists here.");
  }
  function assertDepth(value: number) {
    if (value > PROJECT_FOLDER_LIMITS.depth)
      throw new AppError(
        400,
        `Folders can be nested up to ${PROJECT_FOLDER_LIMITS.depth} levels.`,
      );
  }
  async function create(raw: z.input<typeof projectFolderInput>) {
    const input = projectFolderInput.parse(raw);
    const id = await db.transaction(async (tx) => {
      await active(tx);
      await requireProject(tx, userId, input.projectId, true);
      const parent = input.parentId || null;
      if (parent) {
        const parentDepth = await depth(tx, input.projectId, parent);
        assertDepth(parentDepth + 1);
      }
      const count = await tx.execute(
        sql`select count(*)::int as total from project_folders where user_id=${userId} and project_id=${input.projectId}`,
      );
      if (Number(count.rows[0].total) >= PROJECT_FOLDER_LIMITS.perProject)
        throw new AppError(409, "This project's folder limit has been reached.");
      const normalizedName = normalizeProjectFolderName(input.name);
      await assertSibling(tx, input.projectId, parent, normalizedName);
      try {
        return String(
          (
            await tx.execute(
              sql`insert into project_folders(user_id,project_id,parent_id,name,normalized_name) values(${userId},${input.projectId},${parent},${input.name},${normalizedName}) returning id`,
            )
          ).rows[0].id,
        );
      } catch (error) {
        duplicateFolder(error);
      }
    });
    return get(id);
  }
  return {
    get,
    create,
    async list(projectId: string) {
      await requireProject(db, userId, projectId);
      return {
        items: (
          await db.execute(
            sql`select ${folderColumns} from project_folders f where f.user_id=${userId} and f.project_id=${projectId} order by f.parent_id nulls first,lower(f.name),f.id`,
          )
        ).rows,
      };
    },
    async ensure(raw: z.input<typeof projectFolderPath>) {
      const input = projectFolderPath.parse(raw);
      await requireProject(db, userId, input.projectId, true);
      const parts = input.path
        .split("/")
        .map((part) => part.trim())
        .filter(Boolean);
      if (!parts.length)
        throw new AppError(400, "Choose a folder path.");
      if (parts.length > PROJECT_FOLDER_LIMITS.depth)
        throw new AppError(
          400,
          `Folders can be nested up to ${PROJECT_FOLDER_LIMITS.depth} levels.`,
        );
      if (parts.some((part) => part.length > 80))
        throw new AppError(400, "Folder names can be up to 80 characters.");
      let parentId: string | null = null,
        created = false,
        leafId: string | null = null;
      for (const part of parts) {
        const existing = (await db.execute(
          sql`select id from project_folders where user_id=${userId} and project_id=${input.projectId} and normalized_name=${normalizeProjectFolderName(part)} and parent_id is not distinct from ${parentId} limit 1`,
        )) as unknown as { rows: { id: string }[] };
        if (existing.rows.length) {
          parentId = String(existing.rows[0].id);
        } else {
          const folder = await create({
            projectId: input.projectId,
            name: part,
            parentId,
          });
          parentId = String(folder.id);
          created = true;
        }
        leafId = parentId;
      }
      return { folder: await get(leafId!), created };
    },
    async update(id: string, raw: z.input<typeof projectFolderUpdate>) {
      const input = projectFolderUpdate.parse(raw);
      const updated = await db.transaction(async (tx) => {
        await active(tx);
        const found = await tx.execute(
          sql`select * from project_folders where id=${id} and user_id=${userId} for update`,
        );
        const row = found.rows[0];
        if (!row) throw new AppError(404, "Project folder not found.");
        await requireProject(tx, userId, String(row.project_id), true);
        if (Number(row.revision) !== input.revision)
          throw new AppError(
            409,
            "This folder changed elsewhere. Reload before saving.",
          );
        const projectId = String(row.project_id),
          parentId =
            input.parentId === undefined ? row.parent_id : input.parentId,
          name = input.name === undefined ? String(row.name) : input.name,
          normalizedName = normalizeProjectFolderName(name);
        if (parentId) {
          if (String(parentId) === id)
            throw new AppError(409, "A folder cannot contain itself.");
          const descendant = await tx.execute(
            sql`with recursive descendants(id) as(
              select id from project_folders where id=${id} and user_id=${userId} and project_id=${projectId}
              union all
              select f.id from project_folders f join descendants d on f.parent_id=d.id where f.user_id=${userId} and f.project_id=${projectId}
            ) select id from descendants where id=${parentId} limit 1`,
          );
          if (descendant.rows.length)
            throw new AppError(409, "A folder cannot be moved inside itself.");
          const parentDepth = await depth(tx, projectId, String(parentId));
          const height = await subtreeHeight(tx, projectId, id);
          assertDepth(parentDepth + height);
        } else {
          const height = await subtreeHeight(tx, projectId, id);
          assertDepth(height);
        }
        await assertSibling(
          tx,
          projectId,
          parentId ? String(parentId) : null,
          normalizedName,
          id,
        );
        try {
          return (
            await tx.execute(
              sql`update project_folders set name=${name},normalized_name=${normalizedName},parent_id=${parentId},revision=revision+1,updated_at=now() where id=${id} and user_id=${userId} returning id`,
            )
          ).rows[0].id as string;
        } catch (error) {
          duplicateFolder(error);
        }
      });
      return get(updated);
    },
    async remove(id: string, raw: z.input<typeof projectFolderDelete>) {
      const input = projectFolderDelete.parse(raw);
      return db.transaction(async (tx) => {
        await active(tx);
        const found = await tx.execute(
          sql`select * from project_folders where id=${id} and user_id=${userId} for update`,
        );
        const row = found.rows[0];
        if (!row) throw new AppError(404, "Project folder not found.");
        await requireProject(tx, userId, String(row.project_id), true);
        if (Number(row.revision) !== input.revision)
          throw new AppError(
            409,
            "This folder changed elsewhere. Reload before deleting.",
          );
        const parentId = row.parent_id ? String(row.parent_id) : null;
        await tx.execute(
          sql`update project_folders set parent_id=${parentId},revision=revision+1,updated_at=now() where user_id=${userId} and project_id=${row.project_id} and parent_id=${id}`,
        );
        await tx.execute(
          sql`update resources set project_folder_id=${parentId},revision=revision+1,updated_at=now() where user_id=${userId} and project_folder_id=${id}`,
        );
        await tx.execute(
          sql`delete from project_folders where id=${id} and user_id=${userId}`,
        );
        return { deleted: true, folderId: id, parentId };
      });
    },
    async moveItem(id: string, raw: z.input<typeof projectFolderMove>) {
      const input = projectFolderMove.parse(raw);
      return db.transaction(async (tx) => {
        await active(tx);
        const found = await tx.execute(
          sql`select id,project_id,revision,deleted_at from resources where id=${id} and user_id=${userId} for update`,
        );
        const row = found.rows[0];
        if (!row || !row.project_id || row.deleted_at)
          throw new AppError(404, "Project item not found.");
        await requireProject(tx, userId, String(row.project_id), true);
        if (Number(row.revision) !== input.revision)
          throw new AppError(
            409,
            "This item changed elsewhere. Reload it before moving.",
          );
        await validateProjectFolder(
          tx,
          userId,
          String(row.project_id),
          input.folderId,
        );
        await tx.execute(
          sql`update resources set project_folder_id=${input.folderId},revision=revision+1,updated_at=now() where id=${id} and user_id=${userId}`,
        );
        return { id, folderId: input.folderId };
      });
    },
  };
}
