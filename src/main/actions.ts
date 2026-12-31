import type { Action } from '../shared/shell.ts';
import { isObject } from './json.ts';
import type { JsonObject } from './json.ts';

/** Reads what the app's own page asks for. It is checked like a message from any page. */
export function readAction(value: unknown): Action | undefined {
  if (!isObject(value)) return undefined;
  const action = value['do'];
  switch (action) {
    case 'cancel':
    case 'retry':
    case 'sign-in':
      return { do: action };
    case 'add':
      return typeof value['name'] === 'string' ? { do: action, name: value['name'] } : undefined;
    case 'more':
      return isTexts(value['ids']) ? { do: action, ids: value['ids'] } : undefined;
    default:
      return readTabAction(value);
  }
}

/** The actions on one tab. */
function readTabAction({ do: action, id, name, place }: JsonObject): Action | undefined {
  if (typeof id !== 'string') return undefined;
  if (action === 'select' || action === 'tab-menu') return { do: action, id };
  if (action === 'rename' && typeof name === 'string') return { do: action, id, name };
  if (action === 'move' && typeof place === 'number' && Number.isInteger(place)) {
    return { do: action, id, place };
  }
  return undefined;
}

function isTexts(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}
