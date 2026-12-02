'use strict';

const tracer = require('dd-trace');
const express = require('express');
const pino = require('pino');
const { createLogger } = require('../shared/logger');
const { requestIdMiddleware } = require('../shared/requestIdMiddleware');

const SERVICE = 'auth-service';
const PORT = Number(process.env.PORT || 8005);
const DEMO_PASSWORD = process.env.AUTH_DEMO_PASSWORD || 'demo-pass';

const logger = createLogger(pino, SERVICE);
const app = express();
app.use(express.json());
app.use(requestIdMiddleware({ tracer, logger, dependency: 'auth-service' }));

// Credentials never reach a log line: the completion log only carries status and error_code.
app.post('/login', (req, res) => {
  const { username, password } = req.body || {};
  if (!username || password !== DEMO_PASSWORD) {
    res.locals.error_code = 'FAILED_LOGIN';
    return res.status(401).json({ status: 'rejected', error_code: 'FAILED_LOGIN', request_id: req.id });
  }
  res.json({ status: 'authenticated', request_id: req.id });
});

app.get('/health', (req, res) => res.json({ status: 'ok', service: SERVICE, healthy: true }));

app.listen(PORT, () => logger.info({ msg: 'listening', port: PORT }));
