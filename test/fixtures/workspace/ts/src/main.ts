import { greet } from './util';

export function run(name: string): string {
  const message = greet(name);
  return message;
}
