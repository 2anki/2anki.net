import express, {
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';

import type {
  AccountDeletionProof,
  CheckAccountDeletionProofUseCase,
} from '../../usecases/users/CheckAccountDeletionProofUseCase';

type ProofCheck = Pick<
  CheckAccountDeletionProofUseCase,
  'exemptsUnprovenRequest' | 'methodFor' | 'verify'
>;

function proofFrom(body: unknown): AccountDeletionProof | null {
  if (body == null || typeof body !== 'object') {
    return null;
  }
  const { password, code } = body as Record<string, unknown>;
  if (typeof password === 'string' && password.length > 0) {
    return { kind: 'password', password };
  }
  if (typeof code === 'string' && code.trim().length > 0) {
    return { kind: 'code', code: code.trim() };
  }
  return null;
}

function logOutcome(outcome: string) {
  console.info('account.delete_proof', { outcome });
}

function verifyProof(check: ProofCheck): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    const proof = proofFrom(req.body);
    const owner = Number(res.locals.owner);
    if (proof != null && (await check.verify(owner, proof))) {
      logOutcome(`accepted_${proof.kind}`);
      next();
      return;
    }
    logOutcome('refused');
    res.status(403).json({ code: 'reauth_failed' });
  };
}

export function requireAccountDeletionProof(
  check: ProofCheck,
  attemptLimits: RequestHandler[]
): RequestHandler {
  const provenRequest = express.Router();
  provenRequest.use(...attemptLimits, verifyProof(check));

  return async (req: Request, res: Response, next: NextFunction) => {
    if (proofFrom(req.body) != null) {
      provenRequest(req, res, next);
      return;
    }
    const token: unknown = req.cookies?.token;
    const exempt = await check.exemptsUnprovenRequest({
      token: typeof token === 'string' ? token : '',
      headers: req.headers,
    });
    if (exempt) {
      logOutcome('app_exempt');
      res.locals.unprovenDeletion = true;
      next();
      return;
    }
    const method = await check.methodFor(Number(res.locals.owner));
    logOutcome('required');
    res.status(403).json({ code: 'reauth_required', method });
  };
}
