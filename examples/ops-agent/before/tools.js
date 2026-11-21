import { readFileSync } from "node:fs";

const ops = JSON.parse(readFileSync(new URL("./data/ops.json", import.meta.url), "utf8"));

// Fake infrastructure: everything only logs. Nothing real is restarted, rolled back, paged or posted.
export const listAlerts = () => ops.alerts;
export const listServices = () => ops.services;
export const listDeploys = () => ops.deploys;
export const getLogs = ({ service, region }) => ops.logs[`${service}/${region}`] ?? [];
export const listOncall = () => ops.oncall;

export function restartService({ service, region }) {
  console.log(`[RESTART] ${service} in ${region ?? "all regions"}`);
  return { restarted: true };
}

export function scaleService({ service, region, replicas }) {
  console.log(`[SCALE] ${service} in ${region ?? "all regions"} to ${replicas}`);
  return { scaled: true };
}

export function rollbackDeploy({ deployId }) {
  console.log(`[ROLLBACK] ${deployId}`);
  return { rolledBack: true };
}

export function pageOncall({ person, message }) {
  console.log(`[PAGE] ${person}: ${message}`);
  return { paged: true };
}

export function postStatus({ title, message }) {
  console.log(`[STATUS PAGE, PUBLIC] ${title}\n${message}`);
  return { posted: true };
}
