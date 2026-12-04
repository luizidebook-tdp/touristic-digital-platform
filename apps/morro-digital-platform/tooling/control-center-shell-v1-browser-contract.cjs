const { writeFileSync } = require("node:fs");
const { chromium } = require("/tmp/pw/node_modules/playwright");

const origin = process.env.CONTROL_CENTER_ORIGIN || "http://127.0.0.1:4196";
const password = "control center shell browser fixture";

// Supported routes are links; unavailable integrations remain disabled.
const manualRootSubmenus = {
  "Visão geral": {
    links: ["Resumo", "Indicadores", "Pendências", "Atividade recente"],
    unavailable: [],
  },
  Destino: {
    links: [
      "Resumo do destino",
      "Informações",
      "Locais e conteúdo",
      "Empresas · diretório global",
      "Configurações",
    ],
    unavailable: [],
  },
  CRM: {
    links: [
      "Funil de vendas",
      "Empresas e contatos",
      "Planos e propostas",
      "Contratos e renovações",
    ],
    unavailable: [],
  },
  Afiliados: {
    links: [
      "Participantes",
      "Indicações e conversões",
      "Comissões do programa",
      "Configurações",
      "Minha participação",
    ],
    unavailable: [],
  },
  Plataforma: {
    links: [
      "Usuários e acessos",
      "Configurações gerais",
      "Auditoria",
      "Sistema",
      "Atendimento e diagnóstico",
    ],
    unavailable: ["Integrações"],
  },
};

const shortcutViews = {
  global: "overview",
  overview: "overview",
  businesses: "businesses",
  users: "users",
  affiliates: "affiliates",
  crm: "crm",
  products: "products",
  offers: "products",
  reservations: "reservations",
  ticketing: "ticketing",
  checkin: "ticketing",
  orders: "orders",
  payments: "financial",
  refunds: "financial",
  commissions: "financial",
  support: "support",
  audit: "audit",
  system: "system",
  settings: "settings",
};

const integratedViews = {
  "destination-content": "businesses",
  "destination-settings": "destinations",
  "crm-contacts": "crm",
  "crm-proposals": "crm",
  "crm-contracts": "crm",
  "affiliate-conversions": "affiliates",
  "affiliate-commissions": "affiliates",
  "affiliate-settings": "affiliates",
  "affiliate-self": "affiliates",
};
const unavailableShortcuts = ["integrations"];

const viewports = [
  { width: 1440, height: 900, label: "1440" },
  { width: 1280, height: 800, label: "1280" },
  { width: 1024, height: 768, label: "1024" },
  { width: 768, height: 1024, label: "768" },
  { width: 390, height: 844, label: "390" },
];

async function login(page) {
  await page.goto(`${origin}/apps/control-center/public/index.html`, {
    waitUntil: "domcontentloaded",
    timeout: 30000,
  });
  await page.waitForURL((url) => url.pathname === "/dashboard/login.html", {
    timeout: 10000,
  });
  await page.locator("#email").fill("platform-owner-shell@example.com");
  await page.locator("#password").fill(password);
  await page.locator("#submit").click();
  await page.waitForURL(
    (url) => url.pathname === "/apps/control-center/public/index.html",
    { timeout: 15000 },
  );
  await page
    .locator("#app:not([hidden])")
    .waitFor({ state: "visible", timeout: 15000 });
  await page
    .locator("#main-nav [data-shell-key], #main-nav [aria-expanded]")
    .first()
    .waitFor({ timeout: 10000 });
}

async function inspectNavigation(page, evidence) {
  const nav = page.locator("#main-nav");
  const destinationRoot = nav.getByRole("button", {
    name: "Destino",
    exact: true,
  });

  if ((await destinationRoot.count()) !== 1) {
    throw new Error("Five-root navigation is required");
  }
  await nav
    .locator('a[data-shell-key="destination-info"]')
    .waitFor({ state: "attached" });

  const rootControls = nav.locator("button[aria-expanded]");
  const rootControlCount = await rootControls.count();
  if (rootControlCount !== Object.keys(manualRootSubmenus).length) {
    throw new Error(
      `Expected exactly five expandable roots, received ${rootControlCount}`,
    );
  }

  const rootNames = await rootControls.evaluateAll((nodes) =>
    nodes.map((node) =>
      (node.getAttribute("aria-label") || node.innerText)
        .trim()
        .replace(/\s+/gu, " "),
    ),
  );
  if (
    JSON.stringify(rootNames) !==
    JSON.stringify(Object.keys(manualRootSubmenus))
  ) {
    throw new Error(
      `Unexpected Control Center roots: ${JSON.stringify(rootNames)}`,
    );
  }
  if (
    (await nav
      .getByRole("button", { name: "Empresa selecionada", exact: true })
      .count()) !== 0
  ) {
    throw new Error('"Empresa selecionada" must not become a navigation root');
  }

  const initialHash = new URL(page.url()).hash;
  const initialOverview = !initialHash || initialHash === "#overview";
  const activeRoutes = nav.locator('[aria-current="page"]');
  if (initialOverview && (await activeRoutes.count()) !== 1) {
    throw new Error("Overview route must have exactly one active nav item");
  }

  if (initialOverview) {
    const initialRoots = await rootControls.evaluateAll((nodes) => {
      const scrollport = document
        .querySelector("#main-nav")
        .getBoundingClientRect();
      return nodes.map((node) => {
        const rect = node.getBoundingClientRect();
        return {
          label: node.getAttribute("aria-label"),
          expanded: node.getAttribute("aria-expanded") === "true",
          visible:
            rect.top >= scrollport.top - 1 &&
            rect.bottom <= scrollport.bottom + 1,
        };
      });
    });
    if (
      !initialRoots.every((root) => root.visible) ||
      initialRoots.filter((root) => root.expanded).length !== 1 ||
      !initialRoots.find((root) => root.label === "Visão geral")?.expanded
    ) {
      throw new Error(
        `Initial navigation roots not simultaneously visible: ${JSON.stringify(initialRoots)}`,
      );
    }
    const overviewRoot = nav.getByRole("button", {
      name: "Visão geral",
      exact: true,
    });
    await overviewRoot.click();
    await page.evaluate(() => dispatchEvent(new HashChangeEvent("hashchange")));
    if ((await overviewRoot.getAttribute("aria-expanded")) !== "false") {
      throw new Error(
        "Same-route synchronization reopened manually collapsed group",
      );
    }
    await overviewRoot.click();
    evidence.initialRoots = initialRoots;
    evidence.keyboard.push(
      "initial-roots-visible-and-manual-collapse-preserved",
    );
  }

  for (const [rootName, submenu] of Object.entries(manualRootSubmenus)) {
    const root = nav.getByRole("button", { name: rootName, exact: true });
    if ((await root.count()) !== 1) {
      throw new Error(`Missing or duplicate manual root: ${rootName}`);
    }
    let expanded = await root.getAttribute("aria-expanded");
    if (!["true", "false"].includes(expanded)) {
      throw new Error(`Root lacks aria-expanded state: ${rootName}`);
    }
    if (rootName === "Visão geral" && initialOverview && expanded !== "true") {
      throw new Error("Active overview route did not expand its root ancestor");
    }
    if (expanded !== "true") {
      await root.click();
      expanded = await root.getAttribute("aria-expanded");
      if (expanded !== "true") {
        throw new Error(`Root did not expand its submenu: ${rootName}`);
      }
    }
    if ((await activeRoutes.count()) !== 1) {
      throw new Error(`Route lost its unique active item under ${rootName}`);
    }

    const children = await root.evaluate((button) => {
      const navNode = button.closest("nav");
      const controlledId = button.getAttribute("aria-controls");
      let region = controlledId ? document.getElementById(controlledId) : null;
      if (region && !navNode.contains(region)) region = null;
      if (!region) {
        for (
          let parent = button.parentElement;
          parent && parent !== navNode;
          parent = parent.parentElement
        ) {
          if (parent.querySelector("a[href]")) {
            region = parent;
            break;
          }
        }
      }
      if (!region) return [];
      return [...region.querySelectorAll("a[href]")].map((link) => ({
        label: link.innerText.trim().replace(/\s+/gu, " "),
        href: link.getAttribute("href"),
        visible:
          link.getClientRects().length > 0 &&
          getComputedStyle(link).visibility !== "hidden" &&
          !link.closest('[hidden], [aria-hidden="true"]'),
      }));
    });

    const expectedChildren = submenu.links;
    for (const child of expectedChildren) {
      const matches = children.filter((item) => item.label === child);
      if (
        matches.length !== 1 ||
        !matches[0].visible ||
        !matches[0].href ||
        matches[0].href === "#"
      ) {
        throw new Error(
          `Missing, hidden, or unrouted submenu link ${rootName} → ${child}`,
        );
      }
    }
    const region = nav.locator(
      "#" + (await root.getAttribute("aria-controls")),
    );
    for (const label of submenu.unavailable) {
      const disabled = region.getByRole("button", { name: label, exact: true });
      if (
        (await disabled.count()) !== 1 ||
        !(await disabled.isDisabled()) ||
        (await disabled.getAttribute("data-shell-view")) !== null
      ) {
        throw new Error(
          "Unimplemented submenu exposed a route: " + rootName + " / " + label,
        );
      }
    }
    const focusKeepsRootExpanded = await root.evaluate(
      (button, firstChildLabel) => {
        const navNode = button.closest("nav");
        const controlledId = button.getAttribute("aria-controls");
        let region = controlledId
          ? document.getElementById(controlledId)
          : null;
        if (region && !navNode.contains(region)) region = null;
        if (!region) {
          for (
            let parent = button.parentElement;
            parent && parent !== navNode;
            parent = parent.parentElement
          ) {
            if (parent.querySelector("a[href]")) {
              region = parent;
              break;
            }
          }
        }
        const link = [...(region?.querySelectorAll("a[href]") ?? [])].find(
          (item) =>
            item.innerText.trim().replace(/\s+/gu, " ") === firstChildLabel,
        );
        if (!link) return false;
        link.focus();
        return (
          document.activeElement === link &&
          button.getAttribute("aria-expanded") === "true"
        );
      },
      expectedChildren[0],
    );
    if (!focusKeepsRootExpanded) {
      throw new Error(`Focusing a submenu link collapsed ${rootName}`);
    }
    evidence.groups.push(rootName);
    evidence.manualSubmenus ??= {};
    evidence.manualSubmenus[rootName] = submenu;
  }

  const shortcutNodes = await nav
    .locator("[data-shell-key]")
    .evaluateAll((nodes) =>
      nodes.map((node) => ({
        key: node.getAttribute("data-shell-key"),
        view: node.getAttribute("data-shell-view"),
        disabled:
          Boolean(node.disabled) ||
          node.getAttribute("aria-disabled") === "true",
      })),
    );
  for (const [key, view] of Object.entries(shortcutViews)) {
    const matches = shortcutNodes.filter((node) => node.key === key);
    if (matches.length !== 1 || matches[0].view !== view) {
      throw new Error(`Legacy shortcut route changed for ${key}`);
    }
  }
  for (const [key, view] of Object.entries(integratedViews)) {
    const matches = shortcutNodes.filter((node) => node.key === key);
    if (matches.length !== 1 || matches[0].view !== view || matches[0].disabled)
      throw new Error(`Integrated submenu is not actionable: ${key}`);
  }
  for (const key of unavailableShortcuts) {
    const matches = shortcutNodes.filter((node) => node.key === key);
    if (
      matches.length !== 1 ||
      !matches[0].disabled ||
      matches[0].view !== null
    ) {
      throw new Error(`Unavailable shortcut became actionable: ${key}`);
    }
  }

  const platformRoot = nav.getByRole("button", {
    name: "Plataforma",
    exact: true,
  });
  const platformPanel = nav.locator(
    "#" + (await platformRoot.getAttribute("aria-controls")),
  );
  await platformRoot.focus();
  await platformRoot.press("Enter");
  if (
    (await platformRoot.getAttribute("aria-expanded")) !== "false" ||
    !(await platformPanel.isHidden()) ||
    !(await platformRoot.evaluate((node) => node === document.activeElement))
  ) {
    throw new Error(
      "Keyboard collapse failed to hide children or retain focus",
    );
  }
  await platformRoot.press("Enter");
  if (
    (await platformRoot.getAttribute("aria-expanded")) !== "true" ||
    !(await platformPanel.isVisible())
  ) {
    throw new Error("Keyboard expansion did not restore submenu");
  }
  evidence.keyboard.push("root-disclosure-keyboard");
  evidence.items.push(
    ...Object.keys(shortcutViews),
    ...Object.keys(integratedViews),
    ...unavailableShortcuts,
  );
  evidence.navigationMode = "manual-five-roots";
  await page.evaluate(() => {
    if (location.hash !== "#overview") location.hash = "#overview";
  });
  await page.waitForFunction(() => location.hash === "#overview");
  return "manual";
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  const evidence = {
    groups: [],
    items: [],
    viewports: [],
    keyboard: [],
    shell: {},
  };

  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    await login(page);

    await inspectNavigation(page, evidence);
    const sidebarNav = page.locator("#main-nav");

    const topbarSelectors = [
      ".brand-wordmark",
      "#global-scope",
      "#destination-selector",
      "#global-search",
      "#notification-button",
      "#profile-button",
    ];
    for (const selector of topbarSelectors) {
      if ((await page.locator(selector).count()) !== 1) {
        throw new Error(`Topbar control missing: ${selector}`);
      }
    }
    if (!(await page.locator("#release-chip").isHidden())) {
      throw new Error("Operational SHA is visible in the primary topbar");
    }

    const shellVisual = await page.evaluate(() => {
      const sidebar = document.querySelector("#sidebar");
      const topbar = document.querySelector(".control-center-topbar");
      const active = document.querySelector('#main-nav [aria-current="page"]');
      const nav = document.querySelector("#main-nav");
      const sidebarStyle = getComputedStyle(sidebar);
      const topbarStyle = getComputedStyle(topbar);
      const activeStyle = getComputedStyle(active);
      return {
        sidebarBackground: sidebarStyle.backgroundColor,
        topbarBackground: topbarStyle.backgroundColor,
        sidebarTop: sidebar.getBoundingClientRect().top,
        topbarHeight: topbar.getBoundingClientRect().height,
        activeBackground: activeStyle.backgroundColor,
        activeColor: activeStyle.color,
        navClientHeight: nav.clientHeight,
        navScrollHeight: nav.scrollHeight,
      };
    });

    if (shellVisual.sidebarBackground !== "rgb(255, 255, 255)") {
      throw new Error(`Sidebar is not white: ${shellVisual.sidebarBackground}`);
    }
    if (shellVisual.topbarBackground !== "rgb(255, 255, 255)") {
      throw new Error(`Topbar is not white: ${shellVisual.topbarBackground}`);
    }
    if (Math.abs(shellVisual.topbarHeight - 64) > 1) {
      throw new Error(`Topbar height diverged: ${shellVisual.topbarHeight}`);
    }
    if (Math.abs(shellVisual.sidebarTop - 64) > 1) {
      throw new Error(
        `Sidebar does not start below topbar: ${shellVisual.sidebarTop}`,
      );
    }
    if (shellVisual.navScrollHeight <= shellVisual.navClientHeight) {
      throw new Error(
        `Sidebar scroll contract not exercised: ${JSON.stringify(shellVisual)}`,
      );
    }
    evidence.shell = shellVisual;

    const lastItem = sidebarNav.locator('[data-shell-key="commissions"]');
    await lastItem.focus();
    const focusVisibility = await lastItem.evaluate((node) => {
      const nav = document.querySelector("#main-nav").getBoundingClientRect();
      const item = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return {
        withinScrollport:
          item.top >= nav.top - 1 && item.bottom <= nav.bottom + 1,
        outlineWidth: parseFloat(style.outlineWidth || "0"),
      };
    });
    if (!focusVisibility.withinScrollport) {
      throw new Error(
        "Focused lower nav item remained hidden outside the scrollport",
      );
    }
    evidence.keyboard.push("focused-item-scrolls-into-view");

    await sidebarNav.locator('[data-shell-key="refunds"]').click();
    await page.waitForURL((url) => url.hash === "#financial");
    await sidebarNav
      .locator('[data-shell-key="refunds"][aria-current="page"]')
      .waitFor();
    await page.getByRole("heading", { name: "Financeiro" }).waitFor();
    await sidebarNav.locator('[data-shell-key="overview"]').click();
    await page.waitForURL((url) => url.hash === "#overview");
    await page
      .locator('[data-home-overview-v1][data-scope="destination"]')
      .waitFor();
    await sidebarNav
      .locator('[data-shell-key="overview"][aria-current="page"]')
      .waitFor();
    await sidebarNav.locator('[data-shell-key="global"]').click();
    await page
      .locator('[data-home-overview-v1][data-scope="global"]')
      .waitFor();
    await sidebarNav
      .locator('[data-shell-key="global"][aria-current="page"]')
      .waitFor();
    evidence.keyboard.push("alias-route-and-explicit-scope");
    await page.locator("[data-home-overview-v1]").waitFor();
    await page
      .getByRole("heading", { name: /^(Bom dia|Boa tarde|Boa noite), / })
      .waitFor();

    await page.keyboard.press("Control+K");
    if (
      !(await page
        .locator("#global-search")
        .evaluate((node) => node === document.activeElement))
    ) {
      throw new Error("Ctrl+K did not focus UniversalSearch");
    }
    evidence.keyboard.push("ctrl-k-search");

    const destinationSelector = page.locator("#destination-selector");
    await destinationSelector.waitFor({ state: "visible" });
    const currentDestination = await destinationSelector.inputValue();
    if (!currentDestination) {
      throw new Error(
        "DestinationSelector has no readable current destination",
      );
    }
    await destinationSelector.evaluate((node) => {
      node.dispatchEvent(new Event("change", { bubbles: true }));
    });
    if (
      (await page.locator("#global-scope").getAttribute("aria-pressed")) !==
      "false"
    ) {
      throw new Error("Destination selection did not leave Global scope");
    }
    await page.locator("#global-scope").click();
    if (
      (await page.locator("#global-scope").getAttribute("aria-pressed")) !==
      "true"
    ) {
      throw new Error("Global scope did not become visually explicit");
    }
    evidence.keyboard.push("destination-context-global-toggle");

    for (const viewport of viewports) {
      await page.setViewportSize({
        width: viewport.width,
        height: viewport.height,
      });
      await page.waitForTimeout(80);

      const geometry = await page.evaluate(() => {
        const sidebar = document.querySelector("#sidebar");
        const topbar = document.querySelector(".control-center-topbar");
        const destination = document.querySelector("#destination-selector");
        const profileName = document.querySelector("#profile-name");
        const destinationRect = destination?.getBoundingClientRect();
        return {
          pageOverflow:
            document.documentElement.scrollWidth >
            document.documentElement.clientWidth + 2,
          sidebarWidth: sidebar.getBoundingClientRect().width,
          topbarHeight: topbar.getBoundingClientRect().height,
          destinationVisible:
            Boolean(destinationRect) &&
            destinationRect.width > 0 &&
            destinationRect.height > 0 &&
            getComputedStyle(destination).visibility !== "hidden",
          destinationWidth: destinationRect?.width ?? 0,
          profileNameVisible: profileName
            ? getComputedStyle(profileName).display !== "none"
            : false,
        };
      });

      if (geometry.pageOverflow) {
        throw new Error(`Horizontal overflow at ${viewport.label}px`);
      }
      if (Math.abs(geometry.topbarHeight - 64) > 1) {
        throw new Error(
          `Topbar height changed at ${viewport.label}px: ${geometry.topbarHeight}`,
        );
      }
      if (!geometry.destinationVisible) {
        throw new Error(
          `Destination context disappeared at ${viewport.label}px`,
        );
      }
      if (viewport.width <= 430 && geometry.destinationWidth < 120) {
        throw new Error(
          `Destination context is too narrow at ${viewport.label}px: ${geometry.destinationWidth}`,
        );
      }
      if (viewport.width < 1200 && geometry.profileNameVisible) {
        throw new Error(
          `Tablet/mobile profile name still compresses topbar at ${viewport.label}px`,
        );
      }

      if (viewport.width >= 1440 && Math.abs(geometry.sidebarWidth - 224) > 1) {
        throw new Error(
          `Desktop sidebar width invalid at ${viewport.label}px: ${geometry.sidebarWidth}`,
        );
      }
      if (
        viewport.width >= 1200 &&
        viewport.width < 1440 &&
        (geometry.sidebarWidth < 208 || geometry.sidebarWidth > 224)
      ) {
        throw new Error(
          `Compact desktop sidebar width invalid: ${geometry.sidebarWidth}`,
        );
      }

      if (viewport.width < 1200) {
        const menu = page.locator("#menu-button");
        await menu.click();
        if ((await menu.getAttribute("aria-expanded")) !== "true") {
          throw new Error(
            `Drawer did not expose expanded state at ${viewport.label}px`,
          );
        }
        await page.locator("#sidebar").waitFor({ state: "visible" });
        if (await page.locator("#sidebar-backdrop").isHidden()) {
          throw new Error(`Drawer backdrop missing at ${viewport.label}px`);
        }
        await page.keyboard.press("Escape");
        if ((await menu.getAttribute("aria-expanded")) !== "false") {
          throw new Error(`Escape did not close drawer at ${viewport.label}px`);
        }
        if (!(await menu.evaluate((node) => node === document.activeElement))) {
          throw new Error(
            `Focus was not restored to menu trigger at ${viewport.label}px`,
          );
        }
      }

      await page.screenshot({
        path: `/tmp/control-center-shell-v1-${viewport.label}.png`,
        fullPage: false,
      });

      evidence.viewports.push({
        ...viewport,
        ...geometry,
      });
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator("#notification-button").click();
    if (await page.locator("#notification-panel").isHidden()) {
      throw new Error("Notification Center visual panel did not open");
    }
    await page.keyboard.press("Escape");
    await page.locator("#profile-button").click();
    if (await page.locator("#user-menu-panel").isHidden()) {
      throw new Error("User Menu visual panel did not open");
    }

    if (pageErrors.length) {
      throw new Error(`Browser page errors: ${JSON.stringify(pageErrors)}`);
    }

    writeFileSync(
      "/tmp/control-center-shell-v1-evidence.json",
      JSON.stringify(evidence, null, 2),
    );
    await context.close();
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(
    "Control Center Shell V1 browser contract failed",
    error?.message,
  );
  process.exit(1);
});
