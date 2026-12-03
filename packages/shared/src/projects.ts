import { z } from "zod";
const repositoryUrl = z
  .string()
  .trim()
  .url()
  .max(2048)
  .refine((value) => {
    const u = new URL(value);
    return (
      ["https:", "http:"].includes(u.protocol) && !u.username && !u.password
    );
  }, "Use an HTTP or HTTPS repository URL.")
  .nullable()
  .optional();
export const projectInput = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(4000).default(""),
  repositoryUrl,
});
export const projectUpdate = projectInput
  .partial()
  .extend({
    revision: z.number().int().positive(),
    archived: z.boolean().optional(),
  });
export type Project = {
  id: string;
  name: string;
  description: string;
  repositoryUrl: string | null;
  revision: number;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  itemCount: number;
};

export const PROJECT_FOLDER_LIMITS = { depth: 5, perProject: 100 } as const;
export const displayProjectFolderName = (value: string) =>
  value.normalize("NFKC").replace(/\s+/gu, " ").trim();
export const normalizeProjectFolderName = (value: string) =>
  displayProjectFolderName(value).toLowerCase();
const projectFolderName = z
  .string()
  .transform(displayProjectFolderName)
  .pipe(
    z
      .string()
      .min(1)
      .max(80)
      .refine(
        (value) => !/[\x00-\x1f\x7f]/.test(value),
        "Use a folder name without control characters.",
      ),
  );
export const projectFolderInput = z.object({
  projectId: z.string().uuid(),
  name: projectFolderName,
  parentId: z.string().uuid().nullable().optional(),
});
export const projectFolderUpdate = z
  .object({
    revision: z.number().int().positive(),
    name: projectFolderName.optional(),
    parentId: z.string().uuid().nullable().optional(),
  })
  .refine(
    (value) => value.name !== undefined || value.parentId !== undefined,
    "Choose a name or parent folder to update.",
  );
export const projectFolderDelete = z.object({
  revision: z.number().int().positive(),
});
export const projectFolderPath = z.object({
  projectId: z.string().uuid(),
  path: z.string().trim().min(1).max(500),
});
export const projectFolderMove = z.object({
  revision: z.number().int().positive(),
  folderId: z.string().uuid().nullable(),
});
export const portableProjectFolder = z
  .object({
    id: z.string().uuid(),
    parentId: z.string().uuid().nullable().default(null),
    name: z.string().trim().min(1).max(80),
  })
  .strict();
export type ProjectFolder = {
  id: string;
  projectId: string;
  parentId: string | null;
  name: string;
  revision: number;
  itemCount: number;
  totalItemCount: number;
  createdAt: string;
  updatedAt: string;
};
export const projectDelete = z.object({
  revision: z.number().int().positive(),
  confirmation: z.literal("DELETE"),
});
export const projectItemMove = z.object({
  revision: z.number().int().positive(),
  projectId: z.string().uuid(),
});
export const projectDocumentRestore = z.object({
  revision: z.number().int().positive(),
  historicalRevision: z.number().int().positive(),
});
