import express from "express";
import { createServer as createViteServer } from "vite";
import path from "path";

interface RemoteCommand {
  id: string;
  command: string;
  payload?: any;
  timestamp: number;
}

interface RemoteSSEClient {
  id: string;
  role: "mobile" | "desktop" | "any";
  res: express.Response;
}

interface RemoteRoomSession {
  roomId: string;
  questionData: any | null;
  translatedData: Record<string, any>;
  pacerState: any | null;
  ttsState: any | null;
  pendingCommands: RemoteCommand[];
  desktopConnectedAt: number;
  mobileConnectedAt: number;
  updatedAt: number;
  sseClients: Set<RemoteSSEClient>;
}

const remoteRooms = new Map<string, RemoteRoomSession>();
const globalTranslationCache = new Map<string, any>();

function normalizeRoomId(raw: any): string {
  const clean = String(raw || "DEFAULT")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, "");
  return clean || "DEFAULT";
}

function getOrCreateRoom(rawRoomId: any): RemoteRoomSession {
  const roomId = normalizeRoomId(rawRoomId);
  let room = remoteRooms.get(roomId);
  if (!room) {
    room = {
      roomId,
      questionData: null,
      translatedData: {},
      pacerState: null,
      ttsState: {
        isPlaying: false,
        isPaused: false,
        lang: "en",
        section: "all",
        rate: 1.1,
      },
      pendingCommands: [],
      desktopConnectedAt: 0,
      mobileConnectedAt: 0,
      updatedAt: Date.now(),
      sseClients: new Set(),
    };
    remoteRooms.set(roomId, room);
  }
  return room;
}

function broadcastToRoom(room: RemoteRoomSession, eventType: string, data: any) {
  const enrichedData = {
    type: eventType,
    state: room.questionData,
    ...data,
  };
  const namedPayload = `event: ${eventType}\ndata: ${JSON.stringify(enrichedData)}\n\n`;
  const defaultPayload = `data: ${JSON.stringify(enrichedData)}\n\n`;
  for (const client of Array.from(room.sseClients)) {
    try {
      client.res.write(namedPayload);
      client.res.write(defaultPayload);
    } catch {
      room.sseClients.delete(client);
    }
  }
}

async function translateTextToPtBr(text: string): Promise<string> {
  if (!text || typeof text !== "string" || !text.trim()) return "";
  const clean = text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  if (!clean) return "";

  try {
    // Divide textos longos em blocos de até 1600 caracteres para tradução rápida e íntegra
    const chunks: string[] = [];
    let remaining = clean;
    while (remaining.length > 0) {
      if (remaining.length <= 1600) {
        chunks.push(remaining);
        break;
      }
      let splitIdx = remaining.lastIndexOf(". ", 1600);
      if (splitIdx < 400) splitIdx = remaining.lastIndexOf(" ", 1600);
      if (splitIdx < 200) splitIdx = 1600;
      chunks.push(remaining.slice(0, splitIdx + 1));
      remaining = remaining.slice(splitIdx + 1).trim();
    }

    const translatedChunks: string[] = [];
    for (const chunk of chunks) {
      const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=pt&dt=t&q=${encodeURIComponent(
        chunk
      )}`;
      const response = await fetch(url, {
        headers: {
          "User-Agent": "Mozilla/5.0",
        },
      });
      if (!response.ok) {
        translatedChunks.push(chunk);
        continue;
      }
      const json: any = await response.json();
      if (Array.isArray(json) && Array.isArray(json[0])) {
        const part = json[0].map((seg: any) => (seg && seg[0] ? seg[0] : "")).join("");
        translatedChunks.push(part);
      } else {
        translatedChunks.push(chunk);
      }
    }

    return translatedChunks.join(" ").trim();
  } catch {
    return clean;
  }
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: "25mb" }));

  // Enable CORS so the Chrome Extension on UWorld/Amboss/QBankly and Mobile Devices can send requests directly
  app.use((req, res, next) => {
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") {
      return res.sendStatus(200);
    }
    next();
  });

  // In-memory store for cross-origin sync between Chrome Extension and the Web App
  let latestPacerAction: any = null;
  let pendingFlashcard: any = null;
  let pendingQuestionsQueue: any[] = [];
  let pendingNotesQueue: any[] = [];
  let syncedCardsCatalog: any[] = [];
  let pendingCardActionsQueue: any[] = [];

  // 1. Pacer Sync API
  app.post("/api/pacer-action", (req, res) => {
    latestPacerAction = {
      ...req.body,
      serverTimestamp: Date.now(),
    };
    res.json({ success: true, action: latestPacerAction });
  });

  app.get("/api/pacer-action", (req, res) => {
    res.json({ action: latestPacerAction });
  });

  // 2. Flashcard Import API
  app.post("/api/import-flashcard", (req, res) => {
    pendingFlashcard = {
      ...req.body,
      serverTimestamp: Date.now(),
    };
    res.json({ success: true });
  });

  app.get("/api/import-flashcard", (req, res) => {
    const data = pendingFlashcard;
    if (req.query.consume === "true") {
      pendingFlashcard = null;
    }
    res.json({ cardData: data });
  });

  // 3. Question Bank Auto-Import API
  app.post("/api/import-question", (req, res) => {
    const qData = {
      ...req.body,
      serverTimestamp: Date.now(),
    };
    const existingIdx = pendingQuestionsQueue.findIndex(
      (q) => q.qid && qData.qid && q.qid === qData.qid
    );
    if (existingIdx >= 0) {
      pendingQuestionsQueue[existingIdx] = qData;
    } else {
      pendingQuestionsQueue.push(qData);
    }
    if (pendingQuestionsQueue.length > 100) {
      pendingQuestionsQueue.shift();
    }
    res.json({ success: true, queueLength: pendingQuestionsQueue.length });
  });

  app.get("/api/import-question", (req, res) => {
    const items = [...pendingQuestionsQueue];
    if (req.query.consume === "true") {
      pendingQuestionsQueue = [];
    }
    res.json({ questions: items });
  });

  // 3.5. Study Notebook Quick Note Auto-Import API
  app.post("/api/import-note", (req, res) => {
    const noteData = {
      ...req.body,
      serverTimestamp: Date.now(),
    };
    pendingNotesQueue.push(noteData);
    if (pendingNotesQueue.length > 50) {
      pendingNotesQueue.shift();
    }
    res.json({ success: true, queueLength: pendingNotesQueue.length });
  });

  app.get("/api/import-note", (req, res) => {
    const items = [...pendingNotesQueue];
    if (req.query.consume === "true") {
      pendingNotesQueue = [];
    }
    res.json({ notes: items });
  });

  // 4. Synced Flashcards Catalog & QID Tag Matching API
  app.post("/api/cards-catalog", (req, res) => {
    if (Array.isArray(req.body.cards)) {
      syncedCardsCatalog = req.body.cards;
    }
    res.json({ success: true, total: syncedCardsCatalog.length });
  });

  app.get("/api/matching-cards", (req, res) => {
    const rawQid = ((req.query.qid as string) || "").trim();
    if (!rawQid) {
      return res.json({ cards: [] });
    }
    const cleanQid = rawQid.replace(/^(?:qid|id|q|#)[:\-_]*/i, "").trim();
    const cleanNum = cleanQid.replace(/^0+/, "") || cleanQid;

    const matching = syncedCardsCatalog.filter((card) => {
      if (card.questionId) {
        const cQid = String(card.questionId)
          .replace(/^(?:qid|id|q|#)[:\-_]*/i, "")
          .trim();
        const cNum = cQid.replace(/^0+/, "") || cQid;
        if (cQid === cleanQid || cNum === cleanNum) return true;
      }
      if (Array.isArray(card.qids)) {
        if (
          card.qids.some((q: any) => {
            const s = String(q).trim();
            const sNum = s.replace(/^0+/, "") || s;
            return s === cleanQid || sNum === cleanNum;
          })
        ) {
          return true;
        }
      }
      if (Array.isArray(card.tags)) {
        for (const tag of card.tags) {
          const tStr = String(tag).trim();
          const tLower = tStr.toLowerCase();
          if (
            tLower === cleanQid.toLowerCase() ||
            tLower === `#${cleanQid.toLowerCase()}` ||
            tLower === `qid:${cleanQid.toLowerCase()}` ||
            tLower === `uworld:${cleanQid.toLowerCase()}` ||
            tLower.endsWith(`::${cleanQid.toLowerCase()}`) ||
            tLower.endsWith(`::#${cleanQid.toLowerCase()}`) ||
            tLower.includes(`::${cleanQid.toLowerCase()}::`)
          ) {
            return true;
          }
          const nums: string[] = tStr.match(/\d{1,8}/g) || [];
          if (
            nums.some((n) => {
              const nClean = n.replace(/^0+/, "") || n;
              return n === cleanQid || nClean === cleanNum;
            })
          ) {
            return true;
          }
        }
      }
      if (card.deckName) {
        const dStr = String(card.deckName).trim();
        const nums: string[] = dStr.match(/\d{1,8}/g) || [];
        if (
          nums.some((n) => {
            const nClean = n.replace(/^0+/, "") || n;
            return n === cleanQid || nClean === cleanNum;
          })
        ) {
          return true;
        }
      }
      return false;
    });

    res.json({ cards: matching });
  });

  // 5. Card Activation / Review Today Action Queue (Extension -> App)
  app.post("/api/card-action", (req, res) => {
    const { cardId, action, qid } = req.body;
    if (cardId && action) {
      pendingCardActionsQueue.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        cardId,
        action,
        qid,
        timestamp: Date.now(),
      });
      syncedCardsCatalog = syncedCardsCatalog.map((c) => {
        if (c.id !== cardId) return c;
        if (action === "unsuspend") {
          return { ...c, isSuspended: false };
        }
        if (action === "schedule_today" || action === "activate_today") {
          return { ...c, isSuspended: false, nextReviewDate: Date.now() - 1000, isDue: true };
        }
        return c;
      });
    }
    res.json({ success: true, queueLength: pendingCardActionsQueue.length });
  });

  app.get("/api/card-action", (req, res) => {
    const items = [...pendingCardActionsQueue];
    if (req.query.consume === "true") {
      pendingCardActionsQueue = [];
    }
    res.json({ actions: items });
  });

  // ===========================================================================
  // 6. REMOTE MOBILE CONTROLLER & BILINGUAL TTS HUB (/api/remote/*)
  // ===========================================================================

  // A. Server-Sent Events (SSE) Real-Time Stream for Mobile & Desktop Extension
  app.get("/api/remote/stream/:roomId", (req, res) => {
    const room = getOrCreateRoom(req.params.roomId);
    const role = ((req.query.role as string) || "any") as "mobile" | "desktop" | "any";

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    const now = Date.now();
    if (role === "mobile") room.mobileConnectedAt = now;
    if (role === "desktop") room.desktopConnectedAt = now;

    const client: RemoteSSEClient = {
      id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
      role,
      res,
    };
    room.sseClients.add(client);

    // Send immediate initial snapshot
    const snapshot = {
      type: "INIT",
      roomId: room.roomId,
      state: room.questionData,
      questionData: room.questionData,
      translatedData: room.translatedData,
      pacerState: room.pacerState,
      ttsState: room.ttsState,
      desktopConnected: Date.now() - room.desktopConnectedAt < 25000,
      mobileConnected:
        Date.now() - room.mobileConnectedAt < 25000 ||
        Array.from(room.sseClients).some((c) => c.role === "mobile"),
      updatedAt: room.updatedAt,
    };
    res.write(`event: INIT_STATE\ndata: ${JSON.stringify(snapshot)}\n\n`);
    res.write(`data: ${JSON.stringify(snapshot)}\n\n`);

    // Notify room of connection presence change
    broadcastToRoom(room, "PRESENCE_UPDATE", {
      roomId: room.roomId,
      desktopConnected:
        Date.now() - room.desktopConnectedAt < 25000 ||
        Array.from(room.sseClients).some((c) => c.role === "desktop"),
      mobileConnected:
        Date.now() - room.mobileConnectedAt < 25000 ||
        Array.from(room.sseClients).some((c) => c.role === "mobile"),
      mobileClientsCount: Array.from(room.sseClients).filter((c) => c.role === "mobile").length,
    });

    const keepAliveTimer = setInterval(() => {
      try {
        res.write(`: keepalive ${Date.now()}\n\n`);
      } catch {
        clearInterval(keepAliveTimer);
      }
    }, 15000);

    req.on("close", () => {
      clearInterval(keepAliveTimer);
      room.sseClients.delete(client);
      broadcastToRoom(room, "PRESENCE_UPDATE", {
        roomId: room.roomId,
        desktopConnected:
          Date.now() - room.desktopConnectedAt < 25000 ||
          Array.from(room.sseClients).some((c) => c.role === "desktop"),
        mobileConnected:
          Array.from(room.sseClients).some((c) => c.role === "mobile"),
        mobileClientsCount: Array.from(room.sseClients).filter((c) => c.role === "mobile").length,
      });
    });
  });

  // B. Desktop Extension pushes live Q-Bank state (and optionally consumes pending mobile commands)
  app.post("/api/remote/state", (req, res) => {
    const { roomId, questionData, state, pacerState, ttsState, translatedData, consumeCommands } = req.body || {};
    const room = getOrCreateRoom(roomId);
    const now = Date.now();

    room.desktopConnectedAt = now;
    room.updatedAt = now;

    const incomingQuestion = questionData !== undefined && questionData !== null ? questionData : state;
    if (incomingQuestion !== undefined && incomingQuestion !== null) {
      room.questionData = {
        ...room.questionData,
        ...incomingQuestion,
        updatedAt: now,
      };
      const qid = String(room.questionData.qid || room.questionData.externalId || room.questionData.questionId || "");
      if (qid && globalTranslationCache.has(qid) && !room.translatedData[qid]) {
        room.translatedData[qid] = globalTranslationCache.get(qid);
      }
    }

    if (pacerState !== undefined && pacerState !== null) {
      room.pacerState = pacerState;
    }

    if (ttsState !== undefined && ttsState !== null) {
      room.ttsState = {
        ...room.ttsState,
        ...ttsState,
      };
    }

    if (translatedData && typeof translatedData === "object") {
      room.translatedData = {
        ...room.translatedData,
        ...translatedData,
      };
      for (const [k, v] of Object.entries(translatedData)) {
        globalTranslationCache.set(k, v);
      }
    }

    const hasMobileSSE = Array.from(room.sseClients).some((c) => c.role === "mobile");
    const mobileConnected = hasMobileSSE || now - room.mobileConnectedAt < 20000;

    broadcastToRoom(room, "STATE_UPDATE", {
      roomId: room.roomId,
      state: room.questionData,
      questionData: room.questionData,
      translatedData: room.translatedData,
      pacerState: room.pacerState,
      ttsState: room.ttsState,
      desktopConnected: true,
      mobileConnected,
      updatedAt: now,
    });

    let commandsToReturn: RemoteCommand[] = [];
    if (consumeCommands !== false && room.pendingCommands.length > 0) {
      commandsToReturn = [...room.pendingCommands];
      room.pendingCommands = [];
    }

    res.json({
      success: true,
      roomId: room.roomId,
      mobileConnected,
      commands: commandsToReturn,
    });
  });

  // C. Mobile or Desktop fetches current room state & pending commands
  app.get("/api/remote/state/:roomId", (req, res) => {
    const room = getOrCreateRoom(req.params.roomId);
    const role = (req.query.role as string) || "mobile";
    const now = Date.now();

    if (role === "mobile") {
      room.mobileConnectedAt = now;
    } else if (role === "desktop") {
      room.desktopConnectedAt = now;
    }

    let commands: RemoteCommand[] = [];
    if (role === "desktop" && req.query.consumeCommands === "true") {
      commands = [...room.pendingCommands];
      room.pendingCommands = [];
    }

    const hasMobileSSE = Array.from(room.sseClients).some((c) => c.role === "mobile");
    const hasDesktopSSE = Array.from(room.sseClients).some((c) => c.role === "desktop");

    res.json({
      success: true,
      roomId: room.roomId,
      state: room.questionData,
      questionData: room.questionData,
      translatedData: room.translatedData,
      pacerState: room.pacerState,
      ttsState: room.ttsState,
      desktopConnected: hasDesktopSSE || now - room.desktopConnectedAt < 20000,
      mobileConnected: hasMobileSSE || now - room.mobileConnectedAt < 20000,
      commands,
      updatedAt: room.updatedAt,
    });
  });

  // D. Mobile Controller dispatches a remote command to the Desktop Q-Bank
  app.post("/api/remote/command", (req, res) => {
    const { roomId, command, payload } = req.body || {};
    if (!command) {
      return res.status(400).json({ success: false, error: "Missing command" });
    }

    const cmdType =
      typeof command === "object" && command !== null
        ? String(command.type || command.command || "")
        : String(command);
    const cmdPayload =
      typeof command === "object" && command !== null
        ? command.payload || payload || {}
        : payload || {};

    if (!cmdType) {
      return res.status(400).json({ success: false, error: "Invalid command type" });
    }

    const room = getOrCreateRoom(roomId);
    const now = Date.now();
    room.mobileConnectedAt = now;

    const cmdObj: RemoteCommand = {
      id: `cmd-${now}-${Math.random().toString(36).slice(2, 7)}`,
      command: cmdType,
      payload: cmdPayload,
      timestamp: now,
    };

    room.pendingCommands.push(cmdObj);
    if (room.pendingCommands.length > 50) {
      room.pendingCommands.shift();
    }

    // Optimistic state update on server so phone UI feels 0ms responsive
    if (room.questionData) {
      if ((cmdType === "SELECT_CHOICE" || cmdType === "SELECT_ALT") && cmdPayload?.letter) {
        room.questionData.selectedChoice = cmdPayload.letter;
        if (Array.isArray(room.questionData.choices)) {
          room.questionData.choices = room.questionData.choices.map((c: any) => ({
            ...c,
            isSelected: c.letter === cmdPayload.letter,
          }));
        }
      } else if ((cmdType === "STRIKE_CHOICE" || cmdType === "STRIKE_ALT") && cmdPayload?.letter) {
        const struck: string[] = Array.isArray(room.questionData.struckChoices)
          ? [...room.questionData.struckChoices]
          : [];
        const idx = struck.indexOf(cmdPayload.letter);
        if (idx >= 0) struck.splice(idx, 1);
        else struck.push(cmdPayload.letter);
        room.questionData.struckChoices = struck;
        if (Array.isArray(room.questionData.choices)) {
          room.questionData.choices = room.questionData.choices.map((c: any) => ({
            ...c,
            isStruck: struck.includes(c.letter),
          }));
        }
      }
    }

    broadcastToRoom(room, "REMOTE_COMMAND", cmdObj);

    res.json({
      success: true,
      roomId: room.roomId,
      commandId: cmdObj.id,
    });
  });

  // E. Instant Medical EN -> PT-BR Translation Endpoint for Questions & TTS
  app.post("/api/remote/translate", async (req, res) => {
    const {
      roomId,
      qid,
      fields,
      stem,
      alternatives,
      explanation,
      educationalObjective,
      rawText,
    } = req.body || {};

    try {
      // Single raw text translation mode
      if (rawText && typeof rawText === "string") {
        const translatedText = await translateTextToPtBr(rawText);
        return res.json({ success: true, translatedText });
      }

      // Dictionary of fields mode (sent by RemoteControl.tsx: { stem, choice_A, ..., explanation, objective })
      if (fields && typeof fields === "object") {
        const qidKey = String(qid || "current");
        const entries = Object.entries(fields);
        const translatedPairs = await Promise.all(
          entries.map(async ([key, val]) => {
            const textStr = typeof val === "string" ? val : "";
            if (!textStr.trim()) return [key, ""] as const;
            const pt = await translateTextToPtBr(textStr);
            return [key, pt] as const;
          })
        );
        const translatedFields: Record<string, string> = {};
        for (const [k, v] of translatedPairs) {
          translatedFields[k] = v;
        }
        return res.json({
          success: true,
          qid: qidKey,
          translatedFields,
        });
      }

      const qidKey = String(qid || "current");
      if (qidKey !== "current" && globalTranslationCache.has(qidKey)) {
        const cached = globalTranslationCache.get(qidKey);
        if (
          cached &&
          cached.stem_pt &&
          (!explanation || cached.explanation_pt) &&
          (!educationalObjective || cached.objective_pt)
        ) {
          if (roomId) {
            const room = getOrCreateRoom(roomId);
            room.translatedData[qidKey] = cached;
            broadcastToRoom(room, "TRANSLATION_UPDATE", { qid: qidKey, translation: cached });
          }
          return res.json({ success: true, qid: qidKey, translation: cached, cached: true });
        }
      }

      const [stemPt, expPt, objPt] = await Promise.all([
        stem ? translateTextToPtBr(String(stem)) : Promise.resolve(""),
        explanation ? translateTextToPtBr(String(explanation)) : Promise.resolve(""),
        educationalObjective ? translateTextToPtBr(String(educationalObjective)) : Promise.resolve(""),
      ]);

      const altsArray = Array.isArray(alternatives) ? alternatives : [];
      const translatedAlts = await Promise.all(
        altsArray.map(async (alt: any) => {
          const tText = alt && alt.text ? await translateTextToPtBr(String(alt.text)) : "";
          return {
            ...alt,
            text_pt: tText || alt?.text || "",
          };
        })
      );

      const translationBundle = {
        qid: qidKey,
        stem_pt: stemPt,
        alternatives_pt: translatedAlts,
        explanation_pt: expPt,
        objective_pt: objPt,
        translatedAt: Date.now(),
      };

      if (qidKey !== "current") {
        globalTranslationCache.set(qidKey, translationBundle);
      }

      if (roomId) {
        const room = getOrCreateRoom(roomId);
        room.translatedData[qidKey] = translationBundle;
        broadcastToRoom(room, "TRANSLATION_UPDATE", {
          qid: qidKey,
          translation: translationBundle,
        });
      }

      res.json({
        success: true,
        qid: qidKey,
        translation: translationBundle,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || "Translation failed",
      });
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*all", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
