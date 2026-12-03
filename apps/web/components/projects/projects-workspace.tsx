"use client";
import { UpdatedTime } from "../ui/updated-time";
import { SiteBrand } from "../ui/brand";
import { LifecycleFeedback } from "../workspace/lifecycle-feedback";
import { useWorkspace } from "../workspace/workspace";
import { useCallback, useEffect, useState, type DragEvent, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Plus, Folder, FolderOpen, ChevronRight, Search, Archive, Pencil, Trash2, GripVertical } from "lucide-react";
import type { Project, ProjectFolder, Item } from "@stash/shared";
import { api, ApiError } from "../../lib/api";
import { ItemEditor } from "../items/item-editor";
import { TodoWorkspace } from "../todos/todo-workspace";
export function ProjectsWorkspace({
  id,
  initialQuery = "",
}: {
  id?: string;
  initialQuery?: string;
}) {
  const userId = useWorkspace().user.id,
    search = new URLSearchParams(initialQuery);
  const router = useRouter(),
    [projects, setProjects] = useState<Project[]>([]),
    [project, setProject] = useState<Project | null>(null),
    [items, setItems] = useState<Item[]>([]),
    [folders, setFolders] = useState<ProjectFolder[]>([]),
    [currentFolderId, setCurrentFolderId] = useState<string | null>(() => search.get("folder")),
    [includeSubfolders, setIncludeSubfolders] = useState(() => search.get("subfolders") === "true"),
    [newFolderOpen, setNewFolderOpen] = useState(false),
    [newFolderName, setNewFolderName] = useState(""),
    [editingFolderId, setEditingFolderId] = useState(""),
    [editingFolderName, setEditingFolderName] = useState(""),
    [dragItemId, setDragItemId] = useState(""),
    [draggingFolderId, setDraggingFolderId] = useState(""),
    [dragOverFolder, setDragOverFolder] = useState(""),
    [listLoading, setListLoading] = useState(false);
  const [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [archived, setArchived] = useState(false),
    [query, setQuery] = useState(() => search.get("q") || ""),
    [offset, setOffset] = useState(() =>
      Math.max(0, Math.min(100000, Number(search.get("offset")) || 0)),
    ),
    [total, setTotal] = useState(0),
    [trash, setTrash] = useState(() => search.get("trash") === "true"),
    [projectTab,setProjectTab]=useState<"research"|"tasks">(()=>search.get("tab")==="tasks"?"tasks":"research");
  const [creating, setCreating] = useState(false),
    [editing, setEditing] = useState(false),
    [capture, setCapture] = useState(false),
    [busy, setBusy] = useState(false);
  const [name, setName] = useState(""),
    [description, setDescription] = useState(""),
    [repositoryUrl, setRepositoryUrl] = useState("");
  const params = new URLSearchParams();
  if (query) params.set("q", query);
  if (trash) params.set("trash", "true");
  if (projectTab === "tasks") params.set("tab","tasks");
  if (currentFolderId) params.set("folder", currentFolderId);
  if (includeSubfolders) params.set("subfolders", "true");
  if (offset) params.set("offset", String(offset));
  const returnPath = `/projects/${id}${params.size ? `?${params}` : ""}`;
  useEffect(() => {
    if (id) history.replaceState(history.state, "", returnPath);
  }, [id, returnPath]);
  const load = useCallback(async () => {
    setError("");
    try {
      if (id) {
        const itemParams = new URLSearchParams({
          projectId: id,
          includeArchived: "true",
          location: trash ? "trash" : "library",
          q: query,
          offset: String(offset),
        });
        if (currentFolderId && !trash) {
          itemParams.set("projectFolderId", currentFolderId);
          if (includeSubfolders) itemParams.set("includeSubfolders", "true");
        }
        const [p, r, g] = await Promise.all([
          api<{ project: Project }>(`/projects/${id}`),
          api<{ items: Item[]; total: number }>(`/items?${itemParams}`),
          api<{ items: ProjectFolder[] }>(`/projects/${id}/folders`),
        ]);
        setProject(p.project);
        setItems(r.items);
        setTotal(r.total);
        setFolders(g.items);
        if (currentFolderId && !g.items.some((folder) => folder.id === currentFolderId)) {
          setCurrentFolderId(null);
          setOffset(0);
        }
      } else
        setProjects(
          (await api<{ items: Project[] }>(`/projects?archived=${archived}`))
            .items,
        );
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        router.replace(
          `/signin?next=${encodeURIComponent(id ? `/projects/${id}` : "/projects")}`,
        );
        return;
      }
      setError((e as Error).message);
    } finally {
      setLoading(false);
      setListLoading(false);
    }
  }, [id, query, offset, archived, trash, currentFolderId, includeSubfolders, router]);
  useEffect(() => {
    const timer = setTimeout(() => void load(), 200);
    return () => clearTimeout(timer);
  }, [load]);
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const r = await api<{ project: Project }>(
        id ? `/projects/${id}` : "/projects",
        {
          method: id ? "PATCH" : "POST",
          body: JSON.stringify({
            name,
            description,
            repositoryUrl: repositoryUrl || null,
            ...(id && { revision: project!.revision }),
          }),
        },
      );
      setCreating(false);
      setEditing(false);
      if (!id) router.push(`/projects/${r.project.id}`);
      else await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function archive() {
    if (!project) return;
    setBusy(true);
    try {
      const r = await api<{ project: Project }>(`/projects/${id}`, {
        method: "PATCH",
        body: JSON.stringify({
          revision: project.revision,
          archived: !project.archivedAt,
        }),
      });
      setProject(r.project);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const folderMap = new Map(folders.map((folder) => [folder.id, folder]));
  function folderPath(folderId: string | null): ProjectFolder[] {
    const path: ProjectFolder[] = [];
    let current = folderId ? folderMap.get(folderId) : undefined;
    while (current && path.length <= 5) {
      path.unshift(current);
      current = current.parentId ? folderMap.get(current.parentId) : undefined;
    }
    return path;
  }
  const folderPathLabel = (folderId: string | null) =>
    folderPath(folderId).map((folder) => folder.name).join(" / ");
  const visibleFolders = folders.filter(
    (folder) => (folder.parentId || null) === (currentFolderId || null),
  );
  const breadcrumb = folderPath(currentFolderId);
  function selectFolder(folderId: string | null) {
    setListLoading(true);
    setItems([]);
    setTotal(0);
    setCurrentFolderId(folderId);
    setOffset(0);
    setEditingFolderId("");
    setNewFolderOpen(false);
    setDragItemId("");
    setDraggingFolderId("");
    setDragOverFolder("");
  }
  async function createFolder(event: FormEvent) {
    event.preventDefault();
    if (!newFolderName.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      await api(`/projects/${id}/folders`, {
        method: "POST",
        body: JSON.stringify({
          name: newFolderName,
          parentId: currentFolderId,
        }),
      });
      setNewFolderName("");
      setNewFolderOpen(false);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function renameFolder(event: FormEvent) {
    event.preventDefault();
    const folder = folderMap.get(editingFolderId);
    if (!folder || !editingFolderName.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      await api(`/project-folders/${folder.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          revision: folder.revision,
          name: editingFolderName,
        }),
      });
      setEditingFolderId("");
      setEditingFolderName("");
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function deleteFolder(folder: ProjectFolder) {
    if (
      !confirm(
        `Delete the folder "${folder.name}"? Its items and subfolders move to ${
          folder.parentId ? "the parent folder" : "the project root"
        }. Nothing is deleted from the project.`,
      )
    )
      return;
    setBusy(true);
    setError("");
    try {
      await api(`/project-folders/${folder.id}`, {
        method: "DELETE",
        body: JSON.stringify({ revision: folder.revision }),
      });
      if (currentFolderId === folder.id) {
        setCurrentFolderId(folder.parentId);
        setOffset(0);
      } else {
        await load();
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function moveItemToFolder(item: Item, folderId: string | null) {
    if (busy || (item.projectFolderId || null) === (folderId || null)) return;
    setBusy(true);
    setError("");
    try {
      const result = await api<{ item: Item }>(`/items/${item.id}/move-folder`, {
        method: "POST",
        body: JSON.stringify({ revision: item.revision, folderId }),
      });
      setItems((rows) =>
        rows.map((row) => (row.id === result.item.id ? result.item : row)),
      );
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDragItemId("");
      setDraggingFolderId("");
      setDragOverFolder("");
      setBusy(false);
    }
  }
  async function moveFolderTo(folder: ProjectFolder, parentId: string | null) {
    if (busy || (folder.parentId || null) === (parentId || null)) return;
    setBusy(true);
    setError("");
    try {
      await api(`/project-folders/${folder.id}`, {
        method: "PATCH",
        body: JSON.stringify({ revision: folder.revision, parentId }),
      });
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDragItemId("");
      setDraggingFolderId("");
      setDragOverFolder("");
      setBusy(false);
    }
  }
  async function dropOnFolder(parentId: string | null) {
    if (draggingFolderId) {
      const folder = folderMap.get(draggingFolderId);
      if (folder) await moveFolderTo(folder, parentId);
      return;
    }
    if (dragItemId) {
      const item = items.find((row) => row.id === dragItemId);
      if (item) await moveItemToFolder(item, parentId);
    }
  }
  const folderDropProps = (folderId: string | null) => ({
    onDragOver: (event: DragEvent) => {
      if (!project || project.archivedAt) return;
      event.preventDefault();
      setDragOverFolder(folderId || "root");
    },
    onDragLeave: () => setDragOverFolder(""),
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      const folderDrag = event.dataTransfer.getData("application/x-stash-folder");
      const itemDrag = event.dataTransfer.getData("application/x-stash-item");
      if (folderDrag) {
        const folder = folderMap.get(folderDrag);
        if (folder) void moveFolderTo(folder, folderId);
        return;
      }
      if (itemDrag) {
        const item = items.find((row) => row.id === itemDrag);
        if (item) void moveItemToFolder(item, folderId);
        return;
      }
      void dropOnFolder(folderId);
    },
  });
  const form = (creating || editing) && (
    <section className="project-form">
      <h2>{id ? "Edit project" : "New project"}</h2>
      <form onSubmit={save}>
        <label>
          Project name
          <input
            autoFocus
            required
            maxLength={200}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          Description
          <textarea
            maxLength={4000}
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Optional context for your research"
          />
        </label>
        <label>
          Repository URL
          <input
            type="url"
            maxLength={2048}
            value={repositoryUrl}
            onChange={(e) => setRepositoryUrl(e.target.value)}
            placeholder="Optional"
          />
        </label>
        <div className="form-actions">
          <button
            type="button"
            className="button secondary"
            disabled={busy}
            onClick={() => {
              setCreating(false);
              setEditing(false);
            }}
          >
            Cancel
          </button>
          <button className="button primary" disabled={busy}>
            {busy ? "Saving…" : id ? "Save project" : "Create project"}
          </button>
        </div>
      </form>
    </section>
  );
  return (
    <div className="project-shell">
      <header className="item-header">
        <SiteBrand href="/library" />
        <Link className="item-back" href={id ? "/projects" : "/"}>
          <ArrowLeft size={16} />
          {id ? "All projects" : "Back to library"}
        </Link>
      </header>
      <main className="project-main">
        <LifecycleFeedback userId={userId} onChanged={load} />
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {loading ? (
          <p role="status">Loading projects…</p>
        ) : id && !project ? (
          <h1>Project not found</h1>
        ) : (
          <>
            <div className="project-heading">
              <div>
                <p className="project-eyebrow">
                  {id ? "Project research" : "Workspace"}
                </p>
                <h1>{id ? project!.name : "Projects"}</h1>
              </div>
              {id ? (
                <div className="project-actions">
                  <button
                    className="button secondary"
                    disabled={busy}
                    onClick={() => {
                      setName(project!.name);
                      setDescription(project!.description);
                      setRepositoryUrl(project!.repositoryUrl || "");
                      setEditing((v) => !v);
                    }}
                  >
                    Edit project
                  </button>
                  <button
                    className="button secondary"
                    disabled={busy}
                    onClick={() => void archive()}
                  >
                    <Archive size={15} />
                    {project!.archivedAt ? "Reopen project" : "Archive project"}
                  </button>
                </div>
              ) : (
                <button
                  className="button primary"
                  onClick={() => {
                    setCreating((v) => !v);
                    setName("");
                    setDescription("");
                    setRepositoryUrl("");
                  }}
                >
                  <Plus size={16} />
                  New project
                </button>
              )}
            </div>
            {!id && (
              <p className="project-description">
                A separate place for research and work in progress.
              </p>
            )}
            {id && project!.description && (
              <p className="project-description">{project!.description}</p>
            )}
            {id && project!.repositoryUrl && (
              <a
                className="project-repository"
                href={project!.repositoryUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                Repository ↗
              </a>
            )}
            {id && project!.archivedAt && (
              <p role="status" className="project-archived">
                Archived. Reopen this project to add or edit research.
              </p>
            )}
            {form}
            {!id ? (
              <>
                <div className="project-tabs">
                  <button
                    className={!archived ? "active" : ""}
                    onClick={() => setArchived(false)}
                  >
                    Active
                  </button>
                  <button
                    className={archived ? "active" : ""}
                    onClick={() => setArchived(true)}
                  >
                    Archived
                  </button>
                </div>
                <div className="project-grid">
                  {projects.map((p) => (
                    <Link
                      className="project-card"
                      key={p.id}
                      href={`/projects/${p.id}`}
                    >
                      <Folder size={21} />
                      <h2>{p.name}</h2>
                      {p.description && <p>{p.description}</p>}
                      <div className="project-card-meta">
                        <small>{p.itemCount} {p.itemCount === 1 ? "item" : "items"}</small>
                        <small><UpdatedTime value={p.updatedAt} /></small>
                      </div>
                    </Link>
                  ))}
                </div>
                {!projects.length && (
                  <div className="project-empty">
                    <p>
                      {archived
                        ? "No archived projects."
                        : "Create a project to keep related research together."}
                    </p>
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="project-tabs">
                  <button
                    className={projectTab==="research"&&!trash ? "active" : ""}
                    onClick={() => {
                      setListLoading(true);
                      setProjectTab("research");
                      setTrash(false);
                      setOffset(0);
                    }}
                  >
                    Research
                  </button>
                  <button className={projectTab==="tasks"?"active":""} onClick={()=>{setListLoading(false);setProjectTab("tasks");setTrash(false);setOffset(0);}}>Tasks</button>
                  <button
                    className={projectTab==="research"&&trash ? "active" : ""}
                    onClick={() => {
                      setListLoading(true);
                      setProjectTab("research");
                      setTrash(true);
                      setOffset(0);
                    }}
                  >
                    Trash
                  </button>
                </div>
                {projectTab==="tasks"?<TodoWorkspace projectId={id} initialQuery={initialQuery} embedded readOnly={!!project!.archivedAt}/>:<>
                <div className="project-tools">
                  <label className="project-search">
                    <Search size={17} />
                    <input
                      aria-label="Search project"
                      value={query}
                      onChange={(e) => {
                        setQuery(e.target.value);
                        setOffset(0);
                      }}
                      placeholder="Search this project"
                    />
                  </label>
                  <button
                    className="button primary"
                    disabled={!!project!.archivedAt || trash}
                    onClick={() => setCapture((v) => !v)}
                  >
                    <Plus size={16} />
                    Add research
                  </button>
                </div>
                {!trash && (
                  <section className="project-folders" aria-label="Project folders">
                    <nav
                      className={`project-breadcrumb${dragOverFolder === "root" ? " drop-target" : ""}`}
                      aria-label="Folder path"
                      {...folderDropProps(null)}
                    >
                      <button
                        type="button"
                        aria-current={!currentFolderId ? "page" : undefined}
                        onClick={() => selectFolder(null)}
                      >
                        Project
                      </button>
                      {breadcrumb.map((folder) => (
                        <span key={folder.id}>
                          <ChevronRight size={14} aria-hidden />
                          <button
                            type="button"
                            aria-current={folder.id === currentFolderId ? "page" : undefined}
                            onClick={() => selectFolder(folder.id)}
                          >
                            {folder.name}
                          </button>
                        </span>
                      ))}
                    </nav>
                    <div className="project-folder-toolbar">
                      <button
                        type="button"
                        className="button secondary"
                        disabled={!!project!.archivedAt || busy}
                        onClick={() => setNewFolderOpen((value) => !value)}
                      >
                        <Plus size={15} />
                        New folder
                      </button>
                      {currentFolderId && (
                        <label className="project-folder-scope">
                          <input
                            type="checkbox"
                            checked={includeSubfolders}
                            onChange={(event) => {
                              setIncludeSubfolders(event.target.checked);
                              setOffset(0);
                            }}
                          />
                          Include subfolders
                        </label>
                      )}
                    </div>
                    {newFolderOpen && (
                      <form className="project-folder-form" onSubmit={createFolder}>
                        <label>
                          Folder name
                          <input
                            autoFocus
                            required
                            maxLength={80}
                            value={newFolderName}
                            onChange={(event) => setNewFolderName(event.target.value)}
                            placeholder="Sources, meeting notes, references…"
                          />
                        </label>
                        <div className="form-actions">
                          <button
                            type="button"
                            className="button secondary"
                            onClick={() => setNewFolderOpen(false)}
                          >
                            Cancel
                          </button>
                          <button className="button primary" disabled={busy}>
                            Create folder
                          </button>
                        </div>
                      </form>
                    )}
                    <div className="project-folder-list">
                      {visibleFolders.map((folder) =>
                        editingFolderId === folder.id ? (
                          <form
                            className="project-folder-form inline"
                            key={folder.id}
                            onSubmit={renameFolder}
                          >
                            <label>
                              Folder name
                              <input
                                autoFocus
                                required
                                maxLength={80}
                                value={editingFolderName}
                                onChange={(event) => setEditingFolderName(event.target.value)}
                              />
                            </label>
                            <div className="form-actions">
                              <button
                                type="button"
                                className="button secondary"
                                onClick={() => setEditingFolderId("")}
                              >
                                Cancel
                              </button>
                              <button className="button primary" disabled={busy}>
                                Save folder
                              </button>
                            </div>
                          </form>
                        ) : (
                          <div
                            key={folder.id}
                            className={`project-folder-row${dragOverFolder === folder.id ? " drop-target" : ""}${draggingFolderId === folder.id ? " dragging" : ""}`}
                            draggable={!project!.archivedAt}
                            onDragStart={(event) => {
                              if (project!.archivedAt) return;
                              event.dataTransfer.effectAllowed = "move";
                              event.dataTransfer.setData("application/x-stash-folder", folder.id);
                              setDraggingFolderId(folder.id);
                              setDragItemId("");
                            }}
                            onDragEnd={() => {
                              setDraggingFolderId("");
                              setDragOverFolder("");
                            }}
                            {...folderDropProps(folder.id)}
                          >
                            <button
                              type="button"
                              className="project-folder-link"
                              onClick={() => selectFolder(folder.id)}
                            >
                              <FolderOpen size={18} />
                              <span>{folder.name}</span>
                              <small>
                                {folder.totalItemCount}{" "}
                                {folder.totalItemCount === 1 ? "item" : "items"}
                              </small>
                            </button>
                            <div className="project-folder-actions">
                              <button
                                type="button"
                                className="icon-button"
                                aria-label={`Rename ${folder.name}`}
                                disabled={!!project!.archivedAt || busy}
                                onClick={() => {
                                  setEditingFolderId(folder.id);
                                  setEditingFolderName(folder.name);
                                }}
                              >
                                <Pencil size={15} />
                              </button>
                              <button
                                type="button"
                                className="icon-button"
                                aria-label={`Delete ${folder.name}`}
                                disabled={!!project!.archivedAt || busy}
                                onClick={() => void deleteFolder(folder)}
                              >
                                <Trash2 size={15} />
                              </button>
                            </div>
                          </div>
                        ),
                      )}
                    </div>
                    {!visibleFolders.length && !newFolderOpen && (
                      <p className="project-folder-empty">
                        {currentFolderId
                          ? "No subfolders here. Use New folder to add one."
                          : "No folders yet. Create one, then drag research into it."}
                      </p>
                    )}
                  </section>
                )}
                {capture && (
                  <section className="project-form">
                    <div className="project-heading">
                      <h2>Add research</h2>
                      <button
                        className="button secondary"
                        onClick={() => setCapture(false)}
                      >
                        Close
                      </button>
                    </div>
                    <ItemEditor
                      userId={userId}
                      projectId={id}
                      projectFolderId={currentFolderId}
                      collections={[]}
                      onSaved={async (item) => {
                        setCapture(false);
                        router.push(
                          `/items/${item.id}?returnTo=${encodeURIComponent(returnPath)}`,
                        );
                      }}
                    />
                  </section>
                )}
                {listLoading ? (
                  <p role="status" className="project-list-loading">
                    Loading research…
                  </p>
                ) : (
                  <>
                <div className="project-items">
                  {items.map((item) => (
                    <div
                      className={`project-item-row${dragItemId === item.id ? " dragging" : ""}`}
                      key={item.id}
                      draggable={!project!.archivedAt && !trash}
                      onDragStart={(event) => {
                        if (project!.archivedAt || trash) return;
                        event.dataTransfer.effectAllowed = "move";
                        event.dataTransfer.setData("application/x-stash-item", item.id);
                        setDragItemId(item.id);
                        setDraggingFolderId("");
                      }}
                      onDragEnd={() => {
                        setDragItemId("");
                        setDragOverFolder("");
                      }}
                    >
                      <Link
                        className="project-item"
                        href={`/items/${item.id}?returnTo=${encodeURIComponent(returnPath)}${trash ? "&trash=true" : ""}`}
                      >
                        {!trash && !project!.archivedAt && (
                          <span
                            className="project-item-drag"
                            title="Drag into a folder"
                            aria-hidden
                          >
                            <GripVertical size={16} />
                          </span>
                        )}
                        <div>
                          <span className="project-kind">
                            {item.kind}
                            {item.archivedAt ? " · Archived" : ""}
                            {!trash && item.projectFolderId
                              ? ` · ${folderPathLabel(item.projectFolderId)}`
                              : ""}
                          </span>
                          <h2>{item.title}</h2>
                          {(item.body || item.notes) && (
                            <p>
                              {(item.body || item.notes).replace(/^#+\s*/gm, "")}
                            </p>
                          )}
                        </div>
                        <small>
                          <UpdatedTime value={item.updatedAt} />
                        </small>
                      </Link>
                      {!trash && (
                        <label className="project-item-folder">
                          <span>Folder</span>
                          <select
                            aria-label={`Folder for ${item.title}`}
                            value={item.projectFolderId || ""}
                            disabled={!!project!.archivedAt || busy}
                            onChange={(event) =>
                              void moveItemToFolder(item, event.target.value || null)
                            }
                          >
                            <option value="">Project root</option>
                            {folders.map((folder) => (
                              <option key={folder.id} value={folder.id}>
                                {folderPathLabel(folder.id)}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                    </div>
                  ))}
                </div>
                {!items.length && !capture && (
                  <div className="project-empty">
                    <p>
                      {query
                        ? "No matching research."
                        : currentFolderId
                          ? "This folder is empty. Drag research here, add a subfolder or add new research."
                          : "Save sources, develop an idea or add your research notes."}
                    </p>
                  </div>
                )}
                {total > 24 && (
                  <nav className="pdf-pagination" aria-label="Project pages">
                    <button
                      className="button secondary"
                      disabled={!offset}
                      onClick={() => setOffset((v) => Math.max(0, v - 24))}
                    >
                      Previous
                    </button>
                    <span>
                      {offset + 1}–{Math.min(offset + 24, total)} of {total}
                    </span>
                    <button
                      className="button secondary"
                      disabled={offset + 24 >= total}
                      onClick={() => setOffset((v) => v + 24)}
                    >
                      Next
                    </button>
                  </nav>
                )}
                  </>
                )}
                </>}
              </>
            )}
          </>
        )}
      </main>
    </div>
  );
}
