import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { httpError } from '@maroonedsoftware/errors';
import { scimRoutes } from '../src/fastify/scim.fastify.routes.js';
import { createScimRouter } from '../src/koa/scim.koa.router.js';
import { SCIM_MEDIA_TYPE } from '../src/scim.media.type.js';
import { ScimGroupService } from '../src/services/scim.group.service.js';
import { ScimServiceProviderService } from '../src/services/scim.service.provider.service.js';
import { ScimUserService } from '../src/services/scim.user.service.js';
import { InMemoryGroupRepository, InMemoryUserRepository, silentLogger } from './in.memory.repos.js';

const services = () => ({
  userService: new ScimUserService(new InMemoryUserRepository(), silentLogger),
  groupService: new ScimGroupService(new InMemoryGroupRepository(), silentLogger),
  serviceProviderService: new ScimServiceProviderService(),
});

describe.each([
  ['createScimRouter', createScimRouter],
  ['scimRoutes', scimRoutes],
])('%s routeGuards', (_name, build) => {
  it('refuses to build unguarded routes when the option is missing or empty', () => {
    // @ts-expect-error -- routeGuards is required; a JavaScript caller can still leave it out.
    expect(() => build(services())).toThrow(/routeGuards/);
    expect(() => build({ ...services(), routeGuards: [] })).toThrow(/routeGuards/);
  });

  it("builds open routes when told to with 'none'", () => {
    expect(() => build({ ...services(), routeGuards: 'none' })).not.toThrow();
  });
});

describe('scimRoutes guard order', () => {
  it('refuses a request before its body is parsed', async () => {
    const app = Fastify();
    const parse = vi.fn(async () => ({}));
    app.addContentTypeParser(SCIM_MEDIA_TYPE, parse);
    await app.register(
      scimRoutes({
        ...services(),
        routeGuards: [
          async () => {
            throw httpError(401);
          },
        ],
      }),
    );

    const response = await app.inject({ method: 'POST', url: '/Users', headers: { 'content-type': SCIM_MEDIA_TYPE }, payload: '{}' });

    expect(response.statusCode).toBe(401);
    expect(parse).not.toHaveBeenCalled();
  });
});
