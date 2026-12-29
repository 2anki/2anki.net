import JobRepository from '../../data_layer/JobRepository';

interface CheckRoomForNewJobUseCaseInput {
  owner: string;
  objectId: string;
  maxJobs: number;
}

export class CheckRoomForNewJobUseCase {
  constructor(private readonly jobRepository: JobRepository) {}

  async execute(input: CheckRoomForNewJobUseCaseInput): Promise<boolean> {
    const { owner, objectId, maxJobs } = input;

    const otherActiveJobs =
      await this.jobRepository.countOtherActiveJobsByOwner(owner, objectId);

    return otherActiveJobs < maxJobs;
  }
}
