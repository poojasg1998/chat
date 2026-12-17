const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { Server } = require('socket.io');
const cors = require('cors');

const app = express();
app.use(cors());
app.use(express.json({ limit: '1mb' }));

const dbPath = path.join(__dirname, '..', 'db.json');
const uploadDir = path.join(__dirname, 'uploads');
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB, roughly what WhatsApp allows for documents on mobile data

fs.mkdirSync(uploadDir, { recursive: true });
// First run after a fresh clone: start from the example data (db.json is not in git)
if (!fs.existsSync(dbPath)) {
  fs.copyFileSync(path.join(__dirname, '..', 'db.example.json'), dbPath);
}

function readDatabase() {
  return JSON.parse(fs.readFileSync(dbPath, 'utf-8'));
}

function writeDatabase(data) {
  fs.writeFileSync(dbPath, JSON.stringify(data, null, 2));
}

function publicUser({ id, name, email }) {
  return { id, name, email };
}

/** Text shown in the chat list for a message, like WhatsApp's "📷 Photo". */
function previewText(message) {
  switch (message.type) {
    case 'image': return '📷 Photo';
    case 'video': return '🎥 Video';
    case 'audio': return '🎤 Voice message';
    case 'file': return `📄 ${message.fileName || 'Document'}`;
    default: return message.text || '';
  }
}

/** Group chats have ids starting with "g-"; one-to-one chats are "<userA>_<userB>". */
function isGroupRoom(roomId) {
  return typeof roomId === 'string' && roomId.startsWith('g-');
}

function findGroup(data, roomId) {
  return (data.groups || []).find(g => g.id === roomId);
}

/** Group with its members' names (no emails or passwords). */
function publicGroup(data, group) {
  const users = data.users || [];
  return {
    id: group.id,
    name: group.name,
    createdBy: group.createdBy,
    createdAt: group.createdAt,
    members: group.members
      .map(id => users.find(u => u.id === id))
      .filter(Boolean)
      .map(u => ({ id: u.id, name: u.name }))
  };
}

/** Thread info shown under a message in the main chat: "3 replies · last reply 2:30 PM". */
function withThreadInfo(message, all) {
  const replies = all.filter(r => r.threadId === message.id && !r.deleted);
  if (!replies.length) return message;
  const names = [...new Set(replies.map(r => r.sender))];
  return {
    ...message,
    threadCount: replies.length,
    threadLast: replies[replies.length - 1].timestamp,
    threadUsers: names.slice(-3)
  };
}

/** Is this user part of this chat? (group member, or one of the two people) */
function canSeeRoom(data, roomId, userId) {
  if (!roomId || !userId) return false;
  if (isGroupRoom(roomId)) return !!findGroup(data, roomId)?.members.includes(userId);
  return (data.users || []).some(u => u.id !== userId && [userId, u.id].sort().join('_') === roomId);
}

/** Older messages only stored the sender's name; newer ones store senderId too. */
function isFromUser(message, user) {
  if (message.senderId) return message.senderId === user.id;
  return message.sender === user.name;
}

// ---------- Realtime (Socket.IO on port 3000) ----------
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
  maxHttpBufferSize: 1e6
});

const onlineUsers = new Map(); // userId -> number of open sockets

io.on('connection', (socket) => {
  // Each client registers its user id so it can get notifications for any chat (chat list badges).
  socket.on('register', (userId) => {
    if (!userId) return;
    socket.data.userId = userId;
    socket.join(`user:${userId}`);
    onlineUsers.set(userId, (onlineUsers.get(userId) || 0) + 1);
    io.emit('presence', { userId, online: true });
    deliverPendingReminders(userId);
  });

  socket.on('isOnline', (userId, reply) => {
    if (typeof reply === 'function') reply(onlineUsers.has(userId));
  });

  socket.on('joinRoom', (roomId) => {
    socket.join(roomId);
  });

  socket.on('leaveRoom', (roomId) => {
    socket.leave(roomId);
  });

  // The message is saved through POST /messages first; this only relays it.
  socket.on('sendMessage', ({ roomId, message, recipientId }) => {
    socket.to(roomId).emit('newMessage', message);
    if (isGroupRoom(roomId)) {
      const group = findGroup(readDatabase(), roomId);
      (group?.members || [])
        .filter(id => id !== socket.data.userId)
        .forEach(id => io.to(`user:${id}`).emit('chatUpdated', { roomId }));
    } else if (recipientId) {
      io.to(`user:${recipientId}`).emit('chatUpdated', { roomId });
    }
  });

  socket.on('typing', ({ roomId, sender }) => {
    socket.to(roomId).emit('userTyping', { roomId, sender });
  });

  socket.on('stopTyping', ({ roomId, sender }) => {
    socket.to(roomId).emit('userStoppedTyping', { roomId, sender });
  });

  socket.on('recording', ({ roomId, sender, active }) => {
    socket.to(roomId).emit('userRecording', { roomId, sender, active });
  });

  // Reader opened the chat: mark the other person's messages as read (blue ticks).
  socket.on('markRead', ({ roomId, userId }) => {
    if (!roomId || !userId) return;
    const data = readDatabase();
    const user = (data.users || []).find(u => u.id === userId);
    if (!user) return;
    const readAt = new Date().toISOString();
    const ids = [];
    let changed = false;
    const group = isGroupRoom(roomId) ? findGroup(data, roomId) : null;
    if (isGroupRoom(roomId) && (!group || !group.members.includes(userId))) return;
    (data.messages || []).forEach(m => {
      if (m.roomId !== roomId || isFromUser(m, user) || m.type === 'system') return;
      if (group) {
        // Group: blue ticks once every other member has read it
        m.readBy = m.readBy || [];
        if (m.readBy.includes(userId)) return;
        m.readBy.push(userId);
        changed = true;
        const others = group.members.filter(id => id !== m.senderId);
        if (m.status !== 'read' && others.every(id => m.readBy.includes(id))) {
          m.status = 'read';
          m.readAt = readAt;
          ids.push(m.id);
        }
      } else if (m.status !== 'read') {
        m.status = 'read';
        m.readAt = readAt;
        ids.push(m.id);
        changed = true;
      }
    });
    if (changed) writeDatabase(data);
    if (ids.length) {
      socket.to(roomId).emit('messagesRead', { roomId, ids, readAt });
    }
  });

  socket.on('deleteMessage', ({ roomId, id }) => {
    socket.to(roomId).emit('messageDeleted', { roomId, id });
  });

  socket.on('disconnect', () => {
    const userId = socket.data.userId;
    if (!userId) return;
    const count = (onlineUsers.get(userId) || 1) - 1;
    if (count <= 0) {
      onlineUsers.delete(userId);
      io.emit('presence', { userId, online: false, lastSeen: new Date().toISOString() });
    } else {
      onlineUsers.set(userId, count);
    }
  });
});

// ---------- REST API (port 3001) ----------
app.post('/login', (req, res) => {
  const { email, password } = req.body || {};
  if (typeof email !== 'string' || typeof password !== 'string') {
    return res.status(400).json({ error: 'email and password are required' });
  }

  const user = (readDatabase().users || []).find(
    candidate => candidate.email === email && candidate.password === password
  );
  if (!user) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }
  res.json(publicUser(user));
});

app.get('/users', (_req, res) => {
  res.json((readDatabase().users || []).map(publicUser));
});

app.post('/users', (req, res) => {
  const { name, email, password } = req.body || {};
  if ([name, email, password].some(value => typeof value !== 'string' || !value.trim())) {
    return res.status(400).json({ error: 'name, email, and password are required' });
  }

  const data = readDatabase();
  data.users = data.users || [];
  if (data.users.some(user => user.email.toLowerCase() === email.toLowerCase())) {
    return res.status(409).json({ error: 'A user with this email already exists' });
  }

  const user = { id: randomUUID(), name: name.trim(), email: email.trim(), password };
  data.users.push(user);
  writeDatabase(data);
  res.status(201).json(publicUser(user));
});

// ---------- Export (PDF) ----------
/**
 * GET /messages/export?roomId&userId&from=<ISO>&to=<ISO>&threads=1
 * Every message of the chat between two times (oldest first), for the PDF download.
 */
app.get('/messages/export', (req, res) => {
  const roomId = req.query.roomId?.toString();
  const userId = req.query.userId?.toString();
  const data = readDatabase();
  if (!canSeeRoom(data, roomId, userId)) return res.status(403).json({ error: 'You are not part of this chat' });
  const from = new Date(req.query.from?.toString() || 0).getTime();
  const to = req.query.to ? new Date(req.query.to.toString()).getTime() : Date.now();
  if (Number.isNaN(from) || Number.isNaN(to) || from > to) return res.status(400).json({ error: 'Invalid date range' });
  const withThreads = req.query.threads === '1';
  const inRange = m => { const t = new Date(m.timestamp || 0).getTime(); return t >= from && t <= to; };
  const all = (data.messages || [])
    .filter(m => m.roomId === roomId)
    .sort((a, b) => new Date(a.timestamp || 0) - new Date(b.timestamp || 0));
  const out = all.filter(m => !m.threadId && inRange(m)).slice(0, 5000);
  const replies = withThreads ? all.filter(m => m.threadId && !m.deleted) : [];
  res.json({ messages: out, replies });
});

// ---------- Scheduled messages ----------
// mode "auto":   the server posts the message to the chat at the time, every chosen day.
// mode "remind": at the time, the creator gets a notification; tapping it opens the chat with the text typed in.
const SCHEDULE_MODES = ['auto', 'remind'];

/** Now, in the schedule's own time zone: { date: '2026-12-11', time: '09:30', day: 0-6 } */
function zonedNow(timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23'
  }).formatToParts(new Date()).map(p => [p.type, p.value]));
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday);
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}`, day };
}

/** {date} and {day} in the text become today's date / weekday. */
/**
 * Formatted (WordPad-style) text arrives as HTML. The app filters it again before showing it; here we
 * only keep it if it is small and has nothing script-like (otherwise the plain text is used).
 */
const UNSAFE_HTML = /<\s*\/?\s*(script|iframe|object|embed|style|link|meta|svg|math|img|form|input|base)\b|\son[a-z]+\s*=|javascript\s*:|vbscript\s*:|data\s*:/i;
function cleanHtml(html) {
  if (typeof html !== 'string' || !html.trim() || html.length > 20000) return undefined;
  return UNSAFE_HTML.test(html) ? undefined : html;
}

function fillTemplate(text, timeZone) {
  const now = new Date();
  const date = now.toLocaleDateString('en-IN', { timeZone, day: 'numeric', month: 'short', year: 'numeric' });
  const day = now.toLocaleDateString('en-IN', { timeZone, weekday: 'long' });
  return text.replace(/\{date\}/gi, date).replace(/\{day\}/gi, day);
}

function validTimeZone(tz) {
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; }
}

function cleanSchedule(body, existing = {}) {
  const out = { ...existing };
  if (body.mode !== undefined) {
    if (!SCHEDULE_MODES.includes(body.mode)) throw new Error('mode must be auto or remind');
    out.mode = body.mode;
  }
  if (body.text !== undefined) {
    if (typeof body.text !== 'string' || !body.text.trim() || body.text.length > 4000) throw new Error('Message text is required (max 4000 characters)');
    out.text = body.text.trim();
  }
  if (body.time !== undefined) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(body.time)) throw new Error('time must be HH:mm');
    out.time = body.time;
  }
  if (body.days !== undefined) {
    const days = Array.isArray(body.days) ? [...new Set(body.days.filter(d => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : [];
    if (!days.length) throw new Error('Pick at least one day');
    out.days = days;
  }
  if (body.timeZone !== undefined) {
    if (typeof body.timeZone !== 'string' || !validTimeZone(body.timeZone)) throw new Error('Unknown time zone');
    out.timeZone = body.timeZone;
  }
  if (body.html !== undefined) out.html = cleanHtml(body.html);
  if (body.title !== undefined) out.title = typeof body.title === 'string' ? body.title.trim().slice(0, 80) : '';
  if (body.active !== undefined) out.active = !!body.active;
  return out;
}

app.get('/schedules', (req, res) => {
  const roomId = req.query.roomId?.toString();
  const userId = req.query.userId?.toString();
  const data = readDatabase();
  if (!roomId) {
    // No chat given: every schedule this person made, in chats they are still part of
    if (!userId) return res.status(400).json({ error: 'userId is required' });
    return res.json((data.schedules || []).filter(sc => sc.createdBy === userId && canSeeRoom(data, sc.roomId, userId)));
  }
  if (!canSeeRoom(data, roomId, userId)) return res.status(403).json({ error: 'You are not part of this chat' });
  res.json((data.schedules || []).filter(sc => sc.roomId === roomId));
});

app.post('/schedules', (req, res) => {
  const body = req.body || {};
  const data = readDatabase();
  if (!canSeeRoom(data, body.roomId, body.createdBy)) return res.status(403).json({ error: 'You are not part of this chat' });
  let schedule;
  try {
    schedule = cleanSchedule({ days: [0, 1, 2, 3, 4, 5, 6], timeZone: 'Asia/Kolkata', mode: 'remind', active: true, ...body });
    if (!schedule.text || !schedule.time) throw new Error('text and time are required');
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  schedule = {
    id: randomUUID(), roomId: body.roomId, createdBy: body.createdBy, createdAt: new Date().toISOString(),
    roomName: typeof body.roomName === 'string' ? body.roomName.slice(0, 80) : '',
    contactId: typeof body.contactId === 'string' ? body.contactId : undefined,
    ...schedule
  };
  // Starting today after the time has passed: first run is tomorrow
  const now = zonedNow(schedule.timeZone);
  if (now.time > schedule.time) schedule.lastRunDate = now.date;
  data.schedules = data.schedules || [];
  data.schedules.push(schedule);
  writeDatabase(data);
  res.status(201).json(schedule);
});

/** PATCH /schedules/:id?userId=.. — only the person who made it */
app.patch('/schedules/:id', (req, res) => {
  const data = readDatabase();
  const sc = (data.schedules || []).find(x => x.id === req.params.id);
  if (!sc) return res.status(404).json({ error: 'Schedule not found' });
  if (sc.createdBy !== req.query.userId?.toString()) return res.status(403).json({ error: 'Only the person who made this schedule can change it' });
  try {
    const { roomId, createdBy, id, ...changes } = req.body || {};
    Object.assign(sc, cleanSchedule(changes, sc));
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  writeDatabase(data);
  res.json(sc);
});

app.delete('/schedules/:id', (req, res) => {
  const data = readDatabase();
  const sc = (data.schedules || []).find(x => x.id === req.params.id);
  if (!sc) return res.status(404).json({ error: 'Schedule not found' });
  if (sc.createdBy !== req.query.userId?.toString()) return res.status(403).json({ error: 'Only the person who made this schedule can delete it' });
  data.schedules = data.schedules.filter(x => x.id !== sc.id);
  writeDatabase(data);
  res.json({ id: sc.id });
});

function reminderPayload(sc) {
  return {
    scheduleId: sc.id, roomId: sc.roomId, roomName: sc.roomName, contactId: sc.contactId,
    isGroup: isGroupRoom(sc.roomId), title: sc.title || 'Scheduled message', text: fillTemplate(sc.text, sc.timeZone),
    html: sc.html ? fillTemplate(sc.html, sc.timeZone) : undefined
  };
}

/** Reminders that came due while the person was offline arrive when they next open the app. */
function deliverPendingReminders(userId) {
  const data = readDatabase();
  const due = (data.schedules || []).filter(sc => sc.createdBy === userId && sc.pendingReminder);
  if (!due.length) return;
  due.forEach(sc => {
    io.to(`user:${userId}`).emit('scheduleReminder', reminderPayload(sc));
    delete sc.pendingReminder;
  });
  writeDatabase(data);
}

/** Runs every 20 s: anything due now (or in the last 15 min, if the server was busy/restarting) runs once per day. */
function runSchedules() {
  const data = readDatabase();
  let changed = false;
  for (const sc of data.schedules || []) {
    if (!sc.active) continue;
    const now = zonedNow(sc.timeZone || 'Asia/Kolkata');
    if (sc.lastRunDate === now.date || !sc.days.includes(now.day)) continue;
    const [h, m] = sc.time.split(':').map(Number);
    const [nh, nm] = now.time.split(':').map(Number);
    const late = (nh * 60 + nm) - (h * 60 + m);
    if (late < 0 || late > 15) continue;
    sc.lastRunDate = now.date;
    changed = true;
    if (!canSeeRoom(data, sc.roomId, sc.createdBy)) { sc.active = false; continue; } // left the group
    if (sc.mode === 'auto') {
      const creator = (data.users || []).find(u => u.id === sc.createdBy);
      const group = isGroupRoom(sc.roomId) ? findGroup(data, sc.roomId) : null;
      const message = {
        id: randomUUID(), roomId: sc.roomId, sender: creator?.name || 'Scheduler', senderId: sc.createdBy,
        type: 'text', text: fillTemplate(sc.text, sc.timeZone), scheduled: true, status: 'sent',
        html: sc.html ? fillTemplate(sc.html, sc.timeZone) : undefined,
        readBy: group ? [] : undefined, timestamp: new Date().toISOString()
      };
      data.messages = data.messages || [];
      data.messages.push(message);
      io.to(sc.roomId).emit('newMessage', message);
      const notify = group ? group.members : sc.roomId === [sc.createdBy, sc.contactId].sort().join('_') ? [sc.createdBy, sc.contactId] : [sc.createdBy];
      notify.forEach(id => io.to(`user:${id}`).emit('chatUpdated', { roomId: sc.roomId }));
      console.log(`Scheduled message sent to ${sc.roomId} (${sc.id})`);
    } else if (onlineUsers.has(sc.createdBy)) {
      io.to(`user:${sc.createdBy}`).emit('scheduleReminder', reminderPayload(sc));
    } else {
      sc.pendingReminder = true;
    }
  }
  if (changed) writeDatabase(data);
}
setInterval(() => {
  try { runSchedules(); } catch (err) { console.error('Scheduler error', err); }
}, 20 * 1000);

// ---------- Groups ----------
/** POST /groups { name, memberIds: [...], createdBy } — the creator is always a member. */
app.post('/groups', (req, res) => {
  const { name, memberIds, createdBy } = req.body || {};
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 60) {
    return res.status(400).json({ error: 'Group name is required (max 60 characters)' });
  }
  const data = readDatabase();
  const users = data.users || [];
  const creator = users.find(u => u.id === createdBy);
  if (!creator) return res.status(400).json({ error: 'createdBy must be a user' });
  const members = [...new Set([createdBy, ...(Array.isArray(memberIds) ? memberIds : [])])]
    .filter(id => users.some(u => u.id === id));
  if (members.length < 2) return res.status(400).json({ error: 'Pick at least one other member' });

  const group = { id: `g-${randomUUID()}`, name: name.trim(), members, createdBy, createdAt: new Date().toISOString() };
  data.groups = data.groups || [];
  data.groups.push(group);
  data.messages = data.messages || [];
  data.messages.push({
    id: randomUUID(), roomId: group.id, sender: creator.name, senderId: creator.id, type: 'system',
    text: `${creator.name} created group "${group.name}"`, status: 'read', timestamp: group.createdAt
  });
  writeDatabase(data);
  members.forEach(id => io.to(`user:${id}`).emit('chatUpdated', { roomId: group.id }));
  res.status(201).json(publicGroup(data, group));
});

/** GET /groups/:id?userId=.. — only members can see a group. */
app.get('/groups/:id', (req, res) => {
  const data = readDatabase();
  const group = findGroup(data, req.params.id);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  if (!group.members.includes(req.query.userId?.toString())) {
    return res.status(403).json({ error: 'You are not a member of this group' });
  }
  res.json(publicGroup(data, group));
});

/**
 * GET /messages?roomId=..&limit=30&before=<ISO timestamp>
 * Returns the newest `limit` messages of one room older than `before`, oldest first.
 */
app.get('/messages', (req, res) => {
  const roomId = req.query.roomId?.toString();
  const all = readDatabase().messages || [];
  if (!roomId) {
    return res.json(all);
  }
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 30, 1), 200);
  const before = req.query.before ? new Date(req.query.before.toString()).getTime() : Infinity;

  const byTime = (a, b) => new Date(a.timestamp || 0) - new Date(b.timestamp || 0);
  const inRoom = all.filter(m => m.roomId === roomId).sort(byTime);

  // ?threadId=..: the replies of one message (thread view)
  const threadId = req.query.threadId?.toString();
  if (threadId) {
    const replies = inRoom.filter(m => m.threadId === threadId);
    const page = replies.slice(-200);
    return res.json({ messages: page, hasMore: replies.length > page.length });
  }

  // Main chat: thread replies stay in their thread so they don't clutter the chat
  const roomMessages = inRoom
    .filter(m => !m.threadId)
    .filter(m => new Date(m.timestamp || 0).getTime() < before);

  const page = roomMessages.slice(-limit).map(m => withThreadInfo(m, inRoom));
  res.json({ messages: page, hasMore: roomMessages.length > page.length });
});

const MESSAGE_TYPES = ['text', 'image', 'video', 'audio', 'file'];

app.post('/messages', (req, res) => {
  const body = req.body || {};
  const type = MESSAGE_TYPES.includes(body.type) ? body.type : 'text';
  const { roomId, sender } = body;
  const text = typeof body.text === 'string' ? body.text : '';

  if ([roomId, sender].some(value => typeof value !== 'string' || !value.trim())) {
    return res.status(400).json({ error: 'roomId and sender are required' });
  }
  if (type === 'text' && !text.trim()) {
    return res.status(400).json({ error: 'text is required for a text message' });
  }
  if (type !== 'text' && (typeof body.fileUrl !== 'string' || !body.fileUrl.startsWith('/uploads/'))) {
    return res.status(400).json({ error: 'fileUrl from /upload is required for attachments' });
  }

  const data = readDatabase();
  data.messages = data.messages || [];

  if (isGroupRoom(roomId)) {
    const group = findGroup(data, roomId);
    if (!group || !group.members.includes(body.senderId)) {
      return res.status(403).json({ error: 'You are not a member of this group' });
    }
  }

  // A thread reply belongs to a top-level message of the same chat
  let threadId;
  if (body.threadId !== undefined) {
    const parent = data.messages.find(m => m.id === body.threadId);
    if (!parent || parent.roomId !== roomId || parent.threadId || parent.type === 'system') {
      return res.status(400).json({ error: 'threadId must be a message in this chat' });
    }
    threadId = parent.id;
  }

  // @mentions: only people in this chat
  const group = isGroupRoom(roomId) ? findGroup(data, roomId) : null;
  const mentions = Array.isArray(body.mentions)
    ? [...new Set(body.mentions.filter(id => typeof id === 'string' && (!group || group.members.includes(id))))].slice(0, 50)
    : [];

  const message = {
    id: randomUUID(),
    roomId,
    sender,
    senderId: typeof body.senderId === 'string' ? body.senderId : undefined,
    type,
    text,
    fileUrl: type === 'text' ? undefined : body.fileUrl,
    fileName: type === 'text' ? undefined : body.fileName,
    fileSize: type === 'text' ? undefined : body.fileSize,
    mimeType: type === 'text' ? undefined : body.mimeType,
    duration: type === 'audio' ? body.duration : undefined,
    // Formatted version of a text message (WordPad-style editor)
    html: type === 'text' ? cleanHtml(body.html) : undefined,
    // Voice note transcription (sent together with the voice note)
    transcript: type === 'audio' && typeof body.transcript === 'string' && body.transcript.trim()
      ? body.transcript.trim().slice(0, 5000) : undefined,
    threadId,
    mentions: mentions.length ? mentions : undefined,
    replyTo: body.replyTo && typeof body.replyTo === 'object' ? {
      id: body.replyTo.id,
      sender: body.replyTo.sender,
      preview: body.replyTo.preview
    } : undefined,
    status: 'sent',
    readBy: group ? [] : undefined,
    timestamp: new Date().toISOString()
  };

  data.messages.push(message);
  writeDatabase(data);
  res.status(201).json(message);
});

// Delete for everyone (only the sender may do it)
app.delete('/messages/:id', (req, res) => {
  const userId = req.query.userId?.toString();
  const data = readDatabase();
  const user = (data.users || []).find(u => u.id === userId);
  const message = (data.messages || []).find(m => m.id === req.params.id);
  if (!message) return res.status(404).json({ error: 'Message not found' });
  if (!user || !isFromUser(message, user)) {
    return res.status(403).json({ error: 'Only the sender can delete this message' });
  }
  message.deleted = true;
  message.text = '';
  writeDatabase(data);
  res.json({ id: message.id, roomId: message.roomId });
});

/**
 * POST /upload  (raw file body; headers: X-File-Name, Content-Type)
 * Stores the file in backend/uploads and returns its URL.
 */
app.post(
  '/upload',
  express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES }),
  (req, res) => {
    if (!req.body || !req.body.length) {
      return res.status(400).json({ error: 'File body is empty' });
    }
    const originalName = decodeURIComponent(req.get('X-File-Name') || 'file');
    const ext = path.extname(originalName).replace(/[^.\w]/g, '').slice(0, 10);
    const storedName = `${randomUUID()}${ext}`;
    fs.writeFileSync(path.join(uploadDir, storedName), req.body);
    res.status(201).json({
      fileUrl: `/uploads/${storedName}`,
      fileName: path.basename(originalName),
      fileSize: req.body.length,
      mimeType: req.get('Content-Type') || 'application/octet-stream'
    });
  }
);

app.use('/uploads', express.static(uploadDir, {
  setHeaders: (res, filePath) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Only media plays inline; anything else (html, svg, pdf, docs...) downloads instead of running in the page.
    if (!/\.(png|jpe?g|gif|webp|mp4|webm|ogg|oga|m4a|mp3|wav|aac|mov)$/i.test(filePath)) {
      res.setHeader('Content-Disposition', 'attachment');
    }
  }
}));

// ---------- Summary endpoint for chat list ----------
app.get('/rooms/summary', (req, res) => {
  const userId = req.query.userId?.toString();
  if (!userId) {
    return res.status(400).json({ error: 'userId query param required' });
  }
  const dbData = readDatabase();
  const messages = dbData.messages || [];
  const users = dbData.users || [];
  const me = users.find(u => u.id === userId);
  if (!me) {
    return res.status(404).json({ error: 'User not found' });
  }

  const roomMap = new Map();
  messages.forEach(m => {
    const arr = roomMap.get(m.roomId) || [];
    arr.push(m);
    roomMap.set(m.roomId, arr);
  });

  const summaries = users
    .filter(u => u.id !== userId)
    .map(contact => {
      // (thread replies are counted in their thread, not here)
      const sortedIds = [userId, contact.id].sort();
      const roomId = `${sortedIds[0]}_${sortedIds[1]}`;
      const roomMsgs = (roomMap.get(roomId) || [])
        .filter(m => !m.threadId)
        .sort((a, b) => new Date(a.timestamp || 0) - new Date(b.timestamp || 0));
      const lastMsg = roomMsgs.length ? roomMsgs[roomMsgs.length - 1] : null;
      const unread = roomMsgs.filter(m => !m.deleted && !isFromUser(m, me) && m.status !== 'read').length;
      return {
        roomId,
        contactId: contact.id,
        contactName: contact.name,
        lastMessage: lastMsg ? (lastMsg.deleted ? '🚫 This message was deleted' : previewText(lastMsg)) : '',
        lastFromMe: lastMsg ? isFromUser(lastMsg, me) : false,
        lastStatus: lastMsg ? lastMsg.status || 'sent' : null,
        lastTimestamp: lastMsg ? lastMsg.timestamp : null,
        unreadCount: unread,
        online: onlineUsers.has(contact.id)
      };
    })
;

  // Group chats the user is a member of
  (dbData.groups || []).filter(g => g.members.includes(userId)).forEach(group => {
    const all = (roomMap.get(group.id) || []).sort((a, b) => new Date(a.timestamp || 0) - new Date(b.timestamp || 0));
    const main = all.filter(m => !m.threadId);
    const lastMsg = main.length ? main[main.length - 1] : null;
    const unreadMsgs = all.filter(m => !m.deleted && m.type !== 'system' && !isFromUser(m, me) && !(m.readBy || []).includes(userId));
    let lastMessage = '';
    if (lastMsg) {
      const text = lastMsg.deleted ? '🚫 This message was deleted' : previewText(lastMsg);
      lastMessage = lastMsg.type === 'system' ? text : `${isFromUser(lastMsg, me) ? 'You' : lastMsg.sender}: ${text}`;
    }
    summaries.push({
      roomId: group.id,
      contactId: group.id,
      contactName: group.name,
      isGroup: true,
      memberCount: group.members.length,
      lastMessage,
      lastFromMe: lastMsg ? isFromUser(lastMsg, me) && lastMsg.type !== 'system' : false,
      lastStatus: lastMsg ? lastMsg.status || 'sent' : null,
      lastTimestamp: lastMsg ? lastMsg.timestamp : group.createdAt,
      unreadCount: unreadMsgs.filter(m => !m.threadId).length,
      threadUnread: unreadMsgs.filter(m => m.threadId).length,
      mentioned: unreadMsgs.some(m => (m.mentions || []).includes(userId)),
      online: false
    });
  });

  summaries.sort((a, b) => new Date(b.lastTimestamp || 0) - new Date(a.lastTimestamp || 0));
  res.json(summaries);
});

app.use((err, _req, res, _next) => {
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'File is too large (max 25 MB)' });
  }
  console.error(err);
  res.status(500).json({ error: 'Server error' });
});

const PORT = 3000;
const API_PORT = 3001;
server.listen(PORT, () => {
  console.log(`Real-time chat broker running on http://localhost:${PORT}`);
});
app.listen(API_PORT, () => {
  console.log(`Chat REST API running on http://localhost:${API_PORT}`);
});
