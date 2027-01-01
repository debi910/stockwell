// stockwell.pages.dev: the website's public address. Everything is handed, unchanged, to the console Worker
// (service binding CONSOLE, see ../wrangler.jsonc), which serves the pages and the API and sees this address as its
// own, so firms registered here are given https://stockwell.pages.dev as their CONSOLE_URL.
export default {
  async fetch(request, env) {
    return env.CONSOLE.fetch(request);
  },
};
