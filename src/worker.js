import { handleApi } from "./api.js";

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith("/api/")) return handleApi(request, env);
    // /c/<handle>/ creator pages arrive in the next task.
    return env.ASSETS.fetch(request);
  },
};
