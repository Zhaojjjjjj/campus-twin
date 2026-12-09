import { homedir } from 'node:os';
import { join } from 'node:path';

export const orderFile = () => process.env.TWIN_WORK_ORDERS_FILE || join(homedir(), '.campus-twin', 'work-orders.sqlite');
export const orderSchema = 'CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, eventKey TEXT UNIQUE NOT NULL, data TEXT NOT NULL)';
