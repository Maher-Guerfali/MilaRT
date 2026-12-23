import type { Board, Room, BaseItem, Stroke, RoomExportV2, AIOperation, MindEdge } from './types';

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`${res.status} ${text || res.statusText}`);
  }
  return res.json();
}

/** HTTP status of an error thrown by `req`, or 0 if the server wasn't reached. */
export function errorStatus(e: unknown): number {
  return Number(/^(\d{3}) /.exec((e as Error)?.message || '')?.[1] || 0);
}

export const api = {
  /** Enter a password-protected room. The server answers with a cookie. */
  unlockRoom: (code: string, password: string) =>
    req<{ ok: true; code: string }>('/api/unlock', {
      method: 'POST',
      body: JSON.stringify({ code, password }),
    }),

  /** Set or change a room's password; `null` removes it. */
  setRoomPassword: (code: string, password: string | null, currentPassword?: string) =>
    req<{ ok: true; locked: boolean }>(`/api/rooms/${encodeURIComponent(code)}/password`, {
      method: 'PUT',
      body: JSON.stringify({ password, currentPassword }),
    }),

  createRoom: (name?: string) =>
    req<Room>('/api/rooms', { method: 'POST', body: JSON.stringify({ name }) }),

  getRoom: (code: string) => req<Room>(`/api/rooms/${encodeURIComponent(code)}`),

  getRoomStorage: (code: string) =>
    req<{ storage: BaseItem[] }>(`/api/rooms/${encodeURIComponent(code)}/storage`),

  saveRoomStorage: (code: string, storage: BaseItem[]) =>
    req<{ ok: true; storage: BaseItem[] }>(`/api/rooms/${encodeURIComponent(code)}/storage`, {
      method: 'PUT',
      body: JSON.stringify({ storage }),
    }),

  deleteRoom: (code: string) =>
    req<{ deleted: true; code: string }>(`/api/rooms/${encodeURIComponent(code)}`, { method: 'DELETE' }),

  getBoard: (boardId: string) => req<Board>(`/api/boards/${boardId}`),

  saveBoard: (
    boardId: string,
    items: BaseItem[],
    strokes: Stroke[],
    name?: string,
  ) =>
    req<{ _id: string; updatedAt: string }>(`/api/boards/${boardId}`, {
      method: 'PUT',
      body: JSON.stringify({ items, strokes, name }),
    }),

  createNestedBoard: (roomCode: string, parentBoardId: string, name?: string) =>
    req<{ _id: string; name: string }>(`/api/boards`, {
      method: 'POST',
      body: JSON.stringify({ roomCode, parentBoardId, name }),
    }),

  uploadImage: async (file: File | Blob): Promise<{ url: string }> => {
    const fd = new FormData();
    fd.append('file', file);
    const res = await fetch('/api/upload', { method: 'POST', body: fd });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`upload failed: ${res.status} ${text}`);
    }
    return res.json();
  },

  uploadPdf: async (file: File): Promise<{ url: string }> => {
    const fd = new FormData();
    fd.append('file', file);
    const res = await fetch('/api/upload/pdf', { method: 'POST', body: fd });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`PDF upload failed: ${res.status} ${text}`);
    }
    return res.json();
  },

  uploadVideo: async (file: File | Blob): Promise<{ url: string }> => {
    const fd = new FormData();
    fd.append('file', file);
    const res = await fetch('/api/upload-video', { method: 'POST', body: fd });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`upload failed: ${res.status} ${text}`);
    }
    return res.json();
  },

  sendFeedback: (text: string) =>
    req<{ ok: true }>('/api/feedback', {
      method: 'POST',
      body: JSON.stringify({ text }),
    }),

  // ── Export / Import ────────────────────────────────────────────────

  /** Fetch full room snapshot from server (no embedded images — client embeds them). */
  exportRoom: (code: string) =>
    req<RoomExportV2>(`/api/rooms/${encodeURIComponent(code)}/export`),

  /** Replace all boards in a room with a v2 snapshot (images may be base64 — server re-uploads). */
  importRoom: (code: string, payload: RoomExportV2) =>
    req<{ ok: true; rootBoardId: string; boardCount: number }>(
      `/api/rooms/${encodeURIComponent(code)}/import`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),

  // ── Per-item AI / MCP endpoints ────────────────────────────────────

  /** Add a single item to a board. */
  addItem: (boardId: string, item: BaseItem) =>
    req<{ ok: true; item: BaseItem }>(`/api/boards/${boardId}/items`, {
      method: 'POST',
      body: JSON.stringify(item),
    }),

  /** Partially update one item (top-level fields + deep-merge data). */
  updateItem: (boardId: string, itemId: string, patch: Partial<BaseItem>) =>
    req<{ ok: true; item: BaseItem }>(
      `/api/boards/${boardId}/items/${encodeURIComponent(itemId)}`,
      { method: 'PATCH', body: JSON.stringify(patch) },
    ),

  /** Remove one item from a board. */
  deleteItem: (boardId: string, itemId: string) =>
    req<{ ok: true }>(
      `/api/boards/${boardId}/items/${encodeURIComponent(itemId)}`,
      { method: 'DELETE' },
    ),

  /** Append one or more strokes to a board. */
  addStrokes: (boardId: string, strokes: Stroke[]) =>
    req<{ ok: true; strokeCount: number }>(`/api/boards/${boardId}/strokes`, {
      method: 'POST',
      body: JSON.stringify({ strokes }),
    }),

  /** Clear all strokes on a board. */
  clearStrokes: (boardId: string) =>
    req<{ ok: true }>(`/api/boards/${boardId}/strokes`, { method: 'DELETE' }),

  // ── AI assistant ───────────────────────────────────────────────────

  /** Send a natural-language prompt + current items to the AI.
   *  Returns a list of structured operations + a human-readable explanation. */
  aiChat: (items: BaseItem[], prompt: string) =>
    req<{ operations: AIOperation[]; explanation: string }>('/api/ai/chat', {
      method: 'POST',
      body: JSON.stringify({ items, prompt }),
    }),

  /** Image-to-image edit: send a PNG data URL + prompt, get back edited image URL(s).
   *  - `referenceDataUrls` attaches extra photos that gpt-image-1 uses as visual refs.
   *  - `n` (1-4) asks for multiple variants from the same prompt — returns all in `urls`. */
  aiImageEdit: (
    imageDataUrl: string,
    prompt: string,
    referenceDataUrls?: string[],
    n?: number,
  ) =>
    req<{ url: string; urls: string[] }>('/api/ai/image-edit', {
      method: 'POST',
      body: JSON.stringify({ imageDataUrl, prompt, referenceDataUrls, n }),
    }),

  /** Send the photo to gpt-image-1 to redraw it cleanly (white background,
   *  crisp ink, same layout + colours). Returns a base64 PNG data URL the
   *  client then runs through the trace pipeline. */
  aiWhiteboardClean: (imageDataUrl: string, aspect: number) =>
    req<{ dataUrl: string }>('/api/ai/whiteboard-clean', {
      method: 'POST',
      body: JSON.stringify({ imageDataUrl, aspect }),
    }),

  /** Trace cropped block images into editable polylines (one per ink shape).
   *  Coords are pixels in each region's own crop space — the client maps
   *  them back to world coords. */
  aiWhiteboardTrace: (regions: { dataUrl: string }[]) =>
    req<{ traces: Array<{ index: number; polylines: number[][] }> }>(
      '/api/ai/whiteboard-trace',
      { method: 'POST', body: JSON.stringify({ regions }) },
    ),

  // ── Mind map AI ────────────────────────────────────────────────────

  /** Caption a single image with GPT vision. Accepts a base64 data URL
   *  (preferred — works regardless of host) or a public http(s) URL.
   *  Returns a short 3-7 word caption. */
  captionImage: (image: { dataUrl?: string; url?: string }) =>
    req<{ caption: string }>('/api/ai/caption', {
      method: 'POST',
      body: JSON.stringify(image),
    }),

  /** Infer semantic relationships between board items. Send a compact node
   *  list ({ id, type, label }); get back a list of edges with short
   *  relationship labels. */
  mindmapLinks: (nodes: { id: string; type: string; label: string }[]) =>
    req<{ edges: MindEdge[]; summary: string }>('/api/ai/mindmap', {
      method: 'POST',
      body: JSON.stringify({ nodes }),
    }),

  /** Vision-scan a whiteboard / paper photo. Returns normalized blocks the
   *  client maps onto the canvas at the current viewport centre. */
  aiWhiteboardScan: (imageDataUrl: string) =>
    req<{
      blocks: Array<{
        kind: 'sticky' | 'text';
        text: string;
        color: string | null;
        bbox: { x: number; y: number; w: number; h: number };
      }>;
      explanation: string;
    }>('/api/ai/whiteboard-scan', {
      method: 'POST',
      body: JSON.stringify({ imageDataUrl }),
    }),
};
