// One definition of "closed", "win" and "loss" for every screen and script.
// status says WHY a trade ended; a win is P&L after estimated costs > 0.
import { signalWin } from './mlRanking.js';

export const CLOSED_STATUSES = ['TARGET_HIT', 'SL_HIT', 'TIME_STOP'];
export const isClosed = (s) => CLOSED_STATUSES.includes(s?.status);
export const isWin = (s) => isClosed(s) && signalWin(s);
export const isLoss = (s) => isClosed(s) && !signalWin(s);
