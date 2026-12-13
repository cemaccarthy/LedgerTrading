// LedgerTrading — colour themes. Each theme sets a handful of base colours;
// tints and borders are derived from them in CSS.

export const THEMES = {
  // ----- dark -----
  graphite:  { name: "Graphite",       mode: "dark",  bg: "#0d0e10", panel: "#14161a", panel2: "#1a1d22", line: "#262a31", text: "#e6e8eb", text2: "#a2a8b2", text3: "#6a717c", accent: "#4c8dff", up: "#2ebd85", down: "#f0475b", warn: "#f5a524" },
  midnight:  { name: "Midnight",       mode: "dark",  bg: "#060a13", panel: "#0b111e", panel2: "#10192b", line: "#1b263d", text: "#dfe6f3", text2: "#99a7c1", text3: "#5d6c88", accent: "#5b9cff", up: "#36d399", down: "#ff5c7a", warn: "#fbbf24" },
  carbon:    { name: "Carbon",         mode: "dark",  bg: "#000000", panel: "#0a0a0a", panel2: "#121212", line: "#232323", text: "#f2f2f2", text2: "#a6a6a6", text3: "#636363", accent: "#d9d9d9", up: "#00c076", down: "#ff3b30", warn: "#ff9f0a" },
  obsidian:  { name: "Obsidian",       mode: "dark",  bg: "#0c0a11", panel: "#13101a", panel2: "#1a1623", line: "#2a2436", text: "#ece8f4", text2: "#a9a0bb", text3: "#6c6380", accent: "#a78bfa", up: "#34d399", down: "#fb7185", warn: "#fbbf24" },
  navy:      { name: "Navy Desk",      mode: "dark",  bg: "#0a1726", panel: "#0f2135", panel2: "#132942", line: "#1e3858", text: "#e3edf7", text2: "#9fb4cc", text3: "#64809f", accent: "#38bdf8", up: "#4ade80", down: "#f87171", warn: "#facc15" },
  bloodstone:{ name: "Bloodstone",     mode: "dark",  bg: "#0e0909", panel: "#160e0e", panel2: "#1e1313", line: "#33201f", text: "#f1e7e5", text2: "#b8a3a0", text3: "#7a6360", accent: "#e0625a", up: "#3ccf8e", down: "#ff6b5f", warn: "#f6b73c" },
  amber:     { name: "Amber Terminal", mode: "dark",  bg: "#090600", panel: "#100b02", panel2: "#171004", line: "#2e2209", text: "#ffb000", text2: "#c98a00", text3: "#7d5900", accent: "#ffb000", up: "#5ee38a", down: "#ff5f56", warn: "#ffd24d" },
  phosphor:  { name: "Phosphor",       mode: "dark",  bg: "#020904", panel: "#041109", panel2: "#06190d", line: "#0f2e18", text: "#8dffa6", text2: "#55c86f", text3: "#2f7b44", accent: "#39ff6a", up: "#39ff6a", down: "#ff5252", warn: "#e6ff4d" },
  // ----- light -----
  paper:     { name: "Paper",          mode: "light", bg: "#f2f2f0", panel: "#ffffff", panel2: "#f7f7f5", line: "#e0e0dc", text: "#17181a", text2: "#55585e", text3: "#8a8e95", accent: "#1f6feb", up: "#0f9960", down: "#d93025", warn: "#b7791f" },
  ivory:     { name: "Ivory",          mode: "light", bg: "#f3eee3", panel: "#fffdf7", panel2: "#f9f5ea", line: "#e4dccb", text: "#2a241a", text2: "#6b604d", text3: "#9a8f7a", accent: "#9a6b1f", up: "#2e8b57", down: "#c0392b", warn: "#b7791f" },
  frost:     { name: "Frost",          mode: "light", bg: "#ecf0f6", panel: "#ffffff", panel2: "#f5f7fb", line: "#d8dfea", text: "#0f1b2d", text2: "#4b5b73", text3: "#8796ab", accent: "#2563eb", up: "#059669", down: "#dc2626", warn: "#c2770a" },
  linen:     { name: "Linen",          mode: "light", bg: "#f1ece5", panel: "#fbf9f6", panel2: "#f5f1eb", line: "#e1d9ce", text: "#2b2622", text2: "#6d645b", text3: "#a0968b", accent: "#b4532a", up: "#3f8f5a", down: "#b83b3b", warn: "#b7791f" },
  treasury:  { name: "Treasury",       mode: "light", bg: "#ecf2ee", panel: "#fbfdfb", panel2: "#f2f7f3", line: "#d3ded6", text: "#13261b", text2: "#48604f", text3: "#83968a", accent: "#1e6b45", up: "#1e7d4f", down: "#c2412d", warn: "#a86b12" },
  daylight:  { name: "Daylight",       mode: "light", bg: "#ffffff", panel: "#ffffff", panel2: "#f1f3f6", line: "#cfd5dd", text: "#000000", text2: "#3a3f47", text3: "#6b7280", accent: "#0057ff", up: "#00875a", down: "#de350b", warn: "#b26b00" },
};

export function applyTheme(id) {
  const t = THEMES[id] || THEMES.graphite;
  const r = document.documentElement;
  for (const [k, v] of Object.entries(t)) if (k !== "name" && k !== "mode") r.style.setProperty("--" + k, v);
  r.dataset.mode = t.mode;
  r.style.colorScheme = t.mode;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", t.bg);
  return t;
}
export const themeColors = () => {
  const cs = getComputedStyle(document.documentElement);
  const g = n => cs.getPropertyValue("--" + n).trim();
  return { bg: g("bg"), panel: g("panel"), panel2: g("panel2"), line: g("line"), text: g("text"), text2: g("text2"), text3: g("text3"), accent: g("accent"), up: g("up"), down: g("down"), warn: g("warn"), mode: document.documentElement.dataset.mode };
};
