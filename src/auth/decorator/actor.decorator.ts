import {
  createParamDecorator,
  ExecutionContext,
  SetMetadata,
} from '@nestjs/common';

/**
 * The person signed in, which isn't always the account's owner: a team
 * member works in the owner's account (that's `@GetUser()`), but what they
 * do is saved under their own name.
 */
export interface Actor {
  // the owner's userId, or the team member's id
  id: string;
  name: string;
  role: 'owner' | 'member';
  // the member's Firebase uid (the owner's is their userId)
  uid: string;
}

export const GetActor = createParamDecorator(
  (_: undefined, ctx: ExecutionContext): Actor | undefined =>
    ctx.switchToHttp().getRequest().actor,
);

/** Settings and billing: team members get a 403. */
export const OWNER_ONLY_KEY = 'ownerOnly';
export const OwnerOnly = () => SetMetadata(OWNER_ONLY_KEY, true);

/** "Tia Kane", or the business name when the owner hasn't added theirs. */
export const personName = (
  first?: string | null,
  last?: string | null,
  fallback = '',
) =>
  [first, last]
    .map((s) => s?.trim())
    .filter(Boolean)
    .join(' ') || fallback;

/** Saved with records: who did it, by id and by name at the time. */
export const actorRef = (actor?: Actor) =>
  actor ? { id: actor.id, name: actor.name } : undefined;
