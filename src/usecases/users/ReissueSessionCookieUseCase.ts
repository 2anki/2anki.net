import type AuthenticationService from '../../services/AuthenticationService';

export type SessionExpiryResolver = Pick<
  AuthenticationService,
  'getSessionExpiry'
>;

export class ReissueSessionCookieUseCase {
  constructor(private readonly sessions: () => SessionExpiryResolver) {}

  async execute(token: string): Promise<Date | null> {
    try {
      return await this.sessions().getSessionExpiry(token);
    } catch (error) {
      console.warn('[session-cookie] not re-issued', {
        errorClass:
          error instanceof Error ? error.constructor.name : typeof error,
      });
      return null;
    }
  }
}
