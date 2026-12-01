const m = await import(new URL("./mix.ts", import.meta.url).href);
console.log(JSON.stringify(m.default, null, 1));
