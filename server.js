import express from 'express';
import Database from 'better-sqlite3';

const app = express();

app.use(express.json());

app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET,PUT,OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }
  return next();
});

app.get('/', (req, res) => {
  return res.status(200).send({'message': 'SHIPTIVITY API. Read documentation to see API docs'});
});

// We are keeping one connection alive for the rest of the life application for simplicity
const db = new Database('./clients.db');

// Don't forget to close connection when server gets terminated
const closeDb = () => db.close();
process.on('SIGTERM', closeDb);
process.on('SIGINT', closeDb);

/**
 * Validate id input
 * @param {any} id
 */
const validateId = (id) => {
  if (Number.isNaN(id)) {
    return {
      valid: false,
      messageObj: {
      'message': 'Invalid id provided.',
      'long_message': 'Id can only be integer.',
      },
    };
  }
  const client = db.prepare('select * from clients where id = ? limit 1').get(id);
  if (!client) {
    return {
      valid: false,
      messageObj: {
      'message': 'Invalid id provided.',
      'long_message': 'Cannot find client with that id.',
      },
    };
  }
  return {
    valid: true,
  };
}

/**
 * Validate priority input
 * @param {any} priority
 */
const validatePriority = (priority) => {
  if (Number.isNaN(priority)) {
    return {
      valid: false,
      messageObj: {
      'message': 'Invalid priority provided.',
      'long_message': 'Priority can only be positive integer.',
      },
    };
  }
  return {
    valid: true,
  }
}

/**
 * Get all of the clients. Optional filter 'status'
 * GET /api/v1/clients?status={status} - list all clients, optional parameter status: 'backlog' | 'in-progress' | 'complete'
 */
app.get('/api/v1/clients', (req, res) => {
  const status = req.query.status;
  if (status) {
    // status can only be either 'backlog' | 'in-progress' | 'complete'
    if (status !== 'backlog' && status !== 'in-progress' && status !== 'complete') {
      return res.status(400).send({
        'message': 'Invalid status provided.',
        'long_message': 'Status can only be one of the following: [backlog | in-progress | complete].',
      });
    }
    const clients = db.prepare('select * from clients where status = ?').all(status);
    return res.status(200).send(clients);
  }
  const statement = db.prepare('select * from clients');
  const clients = statement.all();
  return res.status(200).send(clients);
});

/**
 * Get a client based on the id provided.
 * GET /api/v1/clients/{client_id} - get client by id
 */
app.get('/api/v1/clients/:id', (req, res) => {
  const id = parseInt(req.params.id , 10);
  const { valid, messageObj } = validateId(id);
  if (!valid) {
    res.status(400).send(messageObj);
  }
  return res.status(200).send(db.prepare('select * from clients where id = ?').get(id));
});

/**
 * Update client information based on the parameters provided.
 * When status is provided, the client status will be changed
 * When priority is provided, the client priority will be changed with the rest of the clients accordingly
 * Note that priority = 1 means it has the highest priority (should be on top of the swimlane).
 * No client on the same status should not have the same priority.
 * This API should return list of clients on success
 *
 * PUT /api/v1/clients/{client_id} - change the status of a client
 *    Data:
 *      status (optional): 'backlog' | 'in-progress' | 'complete',
 *      priority (optional): integer,
 *
 */
/**
 * Move a client between swimlanes and/or to a new priority.
 * Priority 1 is the top of a lane. Priorities stay unique and contiguous per status.
 * @param {number} clientId
 * @param {string | undefined} nextStatus
 * @param {number | undefined} nextPriority
 */
const moveClient = db.transaction((clientId, nextStatus, nextPriority) => {
  const client = db.prepare('select * from clients where id = ?').get(clientId);
  const currentStatus = client.status;
  const currentPriority = client.priority;
  const statusChanging = nextStatus !== undefined && nextStatus !== currentStatus;
  const priorityProvided = nextPriority !== undefined;

  if (!statusChanging && !priorityProvided) {
    return;
  }
  if (!statusChanging && nextPriority === currentPriority) {
    return;
  }

  const targetStatus = statusChanging ? nextStatus : currentStatus;

  if (statusChanging) {
    db.prepare(`
      update clients
      set priority = priority - 1
      where status = ? and priority > ?
    `).run(currentStatus, currentPriority);

    const destinationCount = db.prepare(
      'select count(*) as count from clients where status = ?'
    ).get(targetStatus).count;
    let priority = priorityProvided ? nextPriority : destinationCount + 1;
    if (priority > destinationCount + 1) {
      priority = destinationCount + 1;
    }

    db.prepare(`
      update clients
      set priority = priority + 1
      where status = ? and priority >= ?
    `).run(targetStatus, priority);

    db.prepare('update clients set status = ?, priority = ? where id = ?')
      .run(targetStatus, priority, clientId);
    return;
  }

  const laneCount = db.prepare(
    'select count(*) as count from clients where status = ?'
  ).get(currentStatus).count;
  let priority = nextPriority;
  if (priority > laneCount) {
    priority = laneCount;
  }
  if (priority === currentPriority) {
    return;
  }

  if (priority < currentPriority) {
    db.prepare(`
      update clients
      set priority = priority + 1
      where status = ? and priority >= ? and priority < ?
    `).run(currentStatus, priority, currentPriority);
  } else {
    db.prepare(`
      update clients
      set priority = priority - 1
      where status = ? and priority > ? and priority <= ?
    `).run(currentStatus, currentPriority, priority);
  }

  db.prepare('update clients set priority = ? where id = ?').run(priority, clientId);
});

app.put('/api/v1/clients/:id', (req, res) => {
  const id = parseInt(req.params.id , 10);
  const { valid, messageObj } = validateId(id);
  if (!valid) {
    return res.status(400).send(messageObj);
  }

  let { status, priority } = req.body;

  if (status !== undefined && status !== 'backlog' && status !== 'in-progress' && status !== 'complete') {
    return res.status(400).send({
      'message': 'Invalid status provided.',
      'long_message': 'Status can only be one of the following: [backlog | in-progress | complete].',
    });
  }

  if (priority !== undefined && priority !== null) {
    priority = Number(priority);
    if (!Number.isInteger(priority) || priority < 1) {
      return res.status(400).send({
        'message': 'Invalid priority provided.',
        'long_message': 'Priority can only be positive integer.',
      });
    }
  } else {
    priority = undefined;
  }

  moveClient(id, status, priority);

  const clients = db.prepare('select * from clients').all();
  return res.status(200).send(clients);
});

app.listen(3001);
console.log('app running on port ', 3001);
