import { ProvisionResult, RacService } from '../../services/ankify/RacService';

class RespinAnkifyClientUseCase {
  constructor(private readonly rac: RacService) {}

  execute(owner: number, sessionToken: string): Promise<ProvisionResult> {
    return this.rac.respin(owner, sessionToken);
  }
}

export default RespinAnkifyClientUseCase;
