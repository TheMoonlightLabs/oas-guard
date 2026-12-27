#!/usr/bin/env node

import { readFile } from 'node:fs/promises';
import { diffSpecs, formatMarkdown, formatSarif } from '../src/index.mjs';

const VERSION = '0.1.0';

function printUsage(stream = process.stdout) {
  stream.write(
    [
      'Usage: oas-guard <old.json> <new.json> [options]',
      '',
      'Options:',
      '  --format <json|md|sarif>   Output format (default: json)',
      '  --fail-on-breaking         Exit with code 1 if breaking changes are detected',
      '  -h, --help                 Show this help message',
      '  -v, --version              Show version number',
      '',
    ].join('\n'),
  );
}

function parseArgs(argv) {
  const positionals = [];
  let format = 'json';
  let failOnBreaking = false;
  let help = false;
  let version = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg === '-v' || arg === '--version') {
      version = true;
    } else if (arg === '--fail-on-breaking') {
      failOnBreaking = true;
    } else if (arg === '--format') {
      if (i + 1 >= argv.length) {
        throw new Error('Missing value for --format');
      }
      format = argv[++i];
    } else if (arg.startsWith('--format=')) {
      format = arg.slice('--format='.length);
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positionals.push(arg);
    }
  }

  const normalizedFormat = format === 'markdown' ? 'md' : format;
  if (!['json', 'md', 'sarif'].includes(normalizedFormat)) {
    throw new Error(`Unsupported format "${format}". Expected json, md, or sarif.`);
  }

  return {
    positionals,
    format: normalizedFormat,
    failOnBreaking,
    help,
    version,
  };
}

async function readJsonFile(filePath, label) {
  let raw;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (err) {
    throw new Error(`Failed to read ${label} file "${filePath}": ${err.message}`);
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid JSON in ${label} file "${filePath}": ${err.message}`);
  }
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n\n`);
    printUsage(process.stderr);
    process.exitCode = 2;
    return;
  }

  if (args.help) {
    printUsage(process.stdout);
    return;
  }

  if (args.version) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }

  if (args.positionals.length !== 2) {
    process.stderr.write('Error: Expected <old.json> and <new.json> file arguments.\n\n');
    printUsage(process.stderr);
    process.exitCode = 2;
    return;
  }

  const [oldPath, newPath] = args.positionals;

  let oldSpec;
  let newSpec;
  try {
    [oldSpec, newSpec] = await Promise.all([
      readJsonFile(oldPath, 'old'),
      readJsonFile(newPath, 'new'),
    ]);
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    process.exitCode = 2;
    return;
  }

  let result;
  try {
    result = diffSpecs(oldSpec, newSpec);
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    process.exitCode = 2;
    return;
  }

  if (args.format === 'md') {
    process.stdout.write(`${formatMarkdown(result)}\n`);
  } else if (args.format === 'sarif') {
    process.stdout.write(`${formatSarif(result, { artifactUri: newPath })}\n`);
  } else {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  }

  if (args.failOnBreaking && !result.summary.safe) {
    process.exitCode = 1;
  }
}

await main();
