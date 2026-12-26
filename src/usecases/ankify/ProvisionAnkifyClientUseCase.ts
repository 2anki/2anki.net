import { ProvisionResult, RacService } from '../../services/ankify/RacService';

class ProvisionAnkifyClientUseCase {
  constructor(private readonly rac: RacService) {}

  execute(owner: number, sessionToken: string): Promise<ProvisionResult> {
    return this.rac.provision(owner, sessionToken);
  }
}

export default ProvisionAnkifyClientUseCase;
