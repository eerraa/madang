// The server with its inside open to a test: calls(service).sendMail(…) is sendMail(service, …), and what the service has itself stays as it is.
import * as archive from '../src/rooms/archive';
import * as admin from '../src/admin';
import * as cleanup from '../src/cleanup';
import * as consoleService from '../src/console-api/service';
import * as deliveries from '../src/mail/deliveries';
import * as agents from '../src/dot/agents';
import * as end from '../src/dot/end';
import * as queue from '../src/dot/queue';
import * as roles from '../src/dot/roles';
import * as workers from '../src/dot/service';
import * as keys from '../src/access/keys';
import * as read from '../src/mail/read';
import * as wait from '../src/mail/wait';
import * as write from '../src/mail/write';
import type { MailService } from '../src/mailbox';
import * as openWork from '../src/rooms/open-work';
import * as roomAdmin from '../src/rooms/admin';
import * as roomStatus from '../src/rooms/status';
import * as rooms from '../src/rooms/rooms';

export * from '../src/mailbox';

const inside: Record<string, unknown> = { ...archive, ...admin, ...cleanup, ...consoleService, ...deliveries, ...agents, ...end, ...queue, ...roles,
  ...workers, ...keys, ...read, ...wait, ...write, ...openWork, ...roomAdmin, ...roomStatus, ...rooms };

export const calls = (service: MailService) => new Proxy(service, {
  get(target, name) {
    const f = typeof name === 'string' ? inside[name] : undefined;
    return typeof f === 'function' ? (...args: unknown[]) => f(target, ...args) : Reflect.get(target, name);
  },
});
