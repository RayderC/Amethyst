import type { NextApiRequest, NextApiResponse } from "next";
import { requireAdmin } from "../../../lib/opsApi";
import { currentModel, deleteModel, listModels, MODEL_NAME_RE, setCurrentModel } from "../../../lib/ai";

/**
 * GET: installed models, the one in use, and whether Ollama answers.
 * PUT { name }: use that installed model. DELETE { name }: remove a model that isn't in use.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!(await requireAdmin(req, res))) return;
  const name = String(req.body?.name ?? "").trim();

  if (req.method === "GET") {
    try {
      res.json({ online: true, current: currentModel(), models: await listModels() });
    } catch {
      res.json({ online: false, current: currentModel(), models: [] });
    }
    return;
  }
  if (!MODEL_NAME_RE.test(name)) { res.status(400).json({ message: "That isn't a valid model name." }); return; }

  try {
    const installed = await listModels();
    const found = installed.find((m) => m.name === name || m.name === `${name}:latest`);
    if (req.method === "PUT") {
      if (!found) { res.status(400).json({ message: "Download that model first." }); return; }
      setCurrentModel(found.name);
      res.json({ ok: true, current: found.name });
    } else if (req.method === "DELETE") {
      if (!found) { res.status(404).json({ message: "That model isn't installed." }); return; }
      if (found.name === currentModel()) { res.status(400).json({ message: "Switch to another model before deleting this one." }); return; }
      await deleteModel(found.name);
      res.json({ ok: true });
    } else res.status(405).end();
  } catch (e) {
    res.status(502).json({ message: `The AI server didn't answer: ${(e as Error).message}` });
  }
}
