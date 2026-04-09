export function mergeRuntimeConfig(
  currentConfigData: Buffer | null,
  targetConfigData: Buffer | null,
) {
  const current = parseTomlDocument(currentConfigData);
  const target = parseTomlDocument(targetConfigData);

  const targetRootKeys = new Set(
    target.rootLines
      .map((line) => rootAssignmentKey(line))
      .filter((entry): entry is string => Boolean(entry)),
  );
  const targetSectionNames = new Set(target.sections.map((entry) => entry.name));

  const filteredCurrentRoot = current.rootLines.filter((line) => {
    const key = rootAssignmentKey(line);
    if (!key) {
      return true;
    }
    return key !== "model_provider" && !targetRootKeys.has(key);
  });
  const filteredCurrentSections = current.sections.filter(
    (section) => !targetSectionNames.has(section.name),
  );

  const outputLines: string[] = [];
  appendLines(filteredCurrentRoot, outputLines);
  appendLines(target.rootLines, outputLines);

  for (const section of target.sections) {
    appendSection(section, outputLines);
  }
  for (const section of filteredCurrentSections) {
    appendSection(section, outputLines);
  }

  const joined = trimBlankLines(outputLines).join("\n");
  return Buffer.from(joined ? `${joined}\n` : "", "utf8");
}

interface TomlSection {
  name: string;
  headerLine: string;
  bodyLines: string[];
}

function parseTomlDocument(data: Buffer | null) {
  if (!data) {
    return {
      rootLines: [] as string[],
      sections: [] as TomlSection[],
    };
  }

  const raw = data.toString("utf8");
  const lines = raw.replaceAll("\r\n", "\n").split("\n");

  const rootLines: string[] = [];
  const sections: TomlSection[] = [];
  let currentSectionName: string | null = null;
  let currentHeaderLine: string | null = null;
  let currentBodyLines: string[] = [];

  for (const line of lines) {
    const nextSectionName = sectionName(line);
    if (nextSectionName) {
      if (currentSectionName && currentHeaderLine) {
        sections.push({
          name: currentSectionName,
          headerLine: currentHeaderLine,
          bodyLines: currentBodyLines,
        });
      }

      currentSectionName = nextSectionName;
      currentHeaderLine = line;
      currentBodyLines = [];
      continue;
    }

    if (!currentSectionName) {
      rootLines.push(line);
    } else {
      currentBodyLines.push(line);
    }
  }

  if (currentSectionName && currentHeaderLine) {
    sections.push({
      name: currentSectionName,
      headerLine: currentHeaderLine,
      bodyLines: currentBodyLines,
    });
  }

  return {
    rootLines,
    sections,
  };
}

function rootAssignmentKey(line: string) {
  const trimmed = line.trim();
  const separatorIndex = trimmed.indexOf("=");
  if (
    !trimmed ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("[") ||
    separatorIndex === -1
  ) {
    return null;
  }

  return trimmed.slice(0, separatorIndex).trim();
}

function sectionName(line: string) {
  const trimmed = line.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) {
    return null;
  }
  return trimmed.slice(1, -1);
}

function appendLines(lines: readonly string[], outputLines: string[]) {
  const trimmed = trimBlankLines(lines);
  if (trimmed.length === 0) {
    return;
  }
  if (outputLines.length > 0 && outputLines.at(-1)?.trim()) {
    outputLines.push("");
  }
  outputLines.push(...trimmed);
}

function appendSection(section: TomlSection, outputLines: string[]) {
  if (outputLines.length > 0 && outputLines.at(-1)?.trim()) {
    outputLines.push("");
  }
  outputLines.push(section.headerLine);
  outputLines.push(...trimTrailingBlankLines(section.bodyLines));
}

function trimBlankLines(lines: readonly string[]) {
  return trimTrailingBlankLines(trimLeadingBlankLines(lines));
}

function trimLeadingBlankLines(lines: readonly string[]) {
  const copy = [...lines];
  while (copy.length > 0 && !copy[0]?.trim()) {
    copy.shift();
  }
  return copy;
}

function trimTrailingBlankLines(lines: readonly string[]) {
  const copy = [...lines];
  while (copy.length > 0 && !copy.at(-1)?.trim()) {
    copy.pop();
  }
  return copy;
}
