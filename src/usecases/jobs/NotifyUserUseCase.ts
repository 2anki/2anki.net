import UsersRepository from '../../data_layer/UsersRepository';
import ParserRules from '../../lib/parser/ParserRules';
import {
  getDefaultEmailService,
  type IEmailService,
} from '../../services/EmailService/EmailService';

const LINK_EMAIL_THRESHOLD_MB = 24;

export interface NotifyUserUseCaseInput {
  owner: string;
  rules: ParserRules;
  key: string;
  deckName: string;
  size: number;
  apkg: Buffer;
  cardCount?: number;
}

type DeckReadyMailer = Pick<
  IEmailService,
  'sendConversionEmail' | 'sendConversionLinkEmail'
>;

type DeckReadyVariant = 'link' | 'attachment';

function describeFailure(
  error: unknown,
  email: string | undefined
): { error: string; code?: string | number; message: string } {
  const name = error instanceof Error ? error.name : 'unknown';
  const rawMessage = error instanceof Error ? error.message : '';
  const message =
    email == null ? rawMessage : rawMessage.replaceAll(email, '[recipient]');
  const code = (error as { code?: unknown } | null)?.code;
  return {
    error: name,
    ...(typeof code === 'string' || typeof code === 'number' ? { code } : {}),
    message,
  };
}

export class NotifyUserUseCase {
  constructor(
    private readonly usersRepository: UsersRepository,
    private readonly mailer: () => DeckReadyMailer = getDefaultEmailService
  ) {}

  async execute(input: NotifyUserUseCaseInput): Promise<void> {
    const { owner, rules, size } = input;

    console.debug('rules.email', rules.EMAIL_NOTIFICATION);

    if (!rules.EMAIL_NOTIFICATION) return;

    const variant: DeckReadyVariant =
      size > LINK_EMAIL_THRESHOLD_MB ? 'link' : 'attachment';

    let email: string | undefined;
    try {
      email = await this.usersRepository.getEmailById(owner);
      if (!email) {
        console.warn('[notify] skipping email — no address on file', { owner });
        return;
      }
      await this.send(email, variant, input);
      console.info('[notify] deck-ready email sent', { owner, variant });
    } catch (error) {
      console.error('[notify] deck-ready email failed', {
        owner,
        variant,
        ...describeFailure(error, email),
      });
    }
  }

  private async send(
    email: string,
    variant: DeckReadyVariant,
    { key, deckName, apkg, cardCount }: NotifyUserUseCaseInput
  ): Promise<void> {
    const emailService = this.mailer();
    if (variant === 'link') {
      const link = `${process.env.DOMAIN}/api/download/u/${key}`;
      await emailService.sendConversionLinkEmail(
        email,
        deckName,
        link,
        cardCount
      );
    } else {
      await emailService.sendConversionEmail(email, deckName, apkg, cardCount);
    }
  }
}
