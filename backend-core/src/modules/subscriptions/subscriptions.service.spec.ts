import { Test, TestingModule } from '@nestjs/testing';
import { SubscriptionsService } from './subscriptions.service.js';
import { SupabaseService } from '../../supabase/supabase.service.js';

import { MetricsService } from '../metrics/metrics.service.js';

describe('SubscriptionsService', () => {
  let service: SubscriptionsService;

  const mockSupabaseBuilder = {
    select: jest.fn().mockReturnThis(),
    eq: jest.fn().mockReturnThis(),
    gte: jest.fn().mockReturnThis(),
    single: jest.fn(),
    maybeSingle: jest.fn(),
    then: jest.fn(),
  };

  const mockSupabaseClient = {
    from: jest.fn().mockReturnValue(mockSupabaseBuilder),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SubscriptionsService,
        {
          provide: SupabaseService,
          useValue: {
            getAdminClient: jest.fn().mockReturnValue(mockSupabaseClient),
          },
        },
        {
          provide: MetricsService,
          useValue: {
            observeDatabaseQueryDuration: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get<SubscriptionsService>(SubscriptionsService);
  });

  afterEach(() => {
    jest.clearAllMocks();
    mockSupabaseBuilder.then.mockImplementation((cb) =>
      cb({ data: null, error: null }),
    );
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('getUserSubscription', () => {
    it('should return subscription details', async () => {
      mockSupabaseBuilder.maybeSingle
        .mockResolvedValueOnce({
          data: { status: 'active', plan_tier: 'pro' },
          error: null,
        })
        .mockResolvedValueOnce({
          data: {
            tier: 'pro',
            allow_illustrations: true,
            allow_pdf: true,
            allow_audio: true,
            allow_byok: false,
            monthly_story_limit: 999,
            daily_story_limit: 100,
            illustration_credits: 100,
          },
          error: null,
        });

      const result = await service.getUserSubscription('user-1');
      expect(result.plan).toEqual('pro');
      expect(result.status).toEqual('active');
      expect(result.features).toContain('STORY_GENERATION');
      expect(result.features).toContain('AUDIO_NARRATION');
      expect(result.limits['STORIES_PER_MONTH']).toEqual(999);
    });

    it('should fallback to free if no active subscription', async () => {
      mockSupabaseBuilder.maybeSingle
        .mockResolvedValueOnce({ data: null, error: null })
        .mockResolvedValueOnce({
          data: {
            tier: 'free',
            allow_illustrations: false,
            allow_pdf: false,
            allow_audio: false,
            allow_byok: false,
            monthly_story_limit: 5,
            daily_story_limit: 2,
            illustration_credits: 10,
          },
          error: null,
        });

      const result = await service.getUserSubscription('user-1');
      expect(result.plan).toEqual('free');
      expect(result.status).toEqual('active');
      expect(result.features).toContain('STORY_GENERATION');
      expect(result.features).not.toContain('AUDIO_NARRATION');
    });

    it('should throw instead of silently degrading to free on query error', async () => {
      mockSupabaseBuilder.maybeSingle.mockResolvedValueOnce({
        data: null,
        error: { message: 'column "plan_id" does not exist' },
      });

      await expect(service.getUserSubscription('user-1')).rejects.toThrow(
        'Failed to load subscription',
      );
    });
  });

  describe('canAccessFeature', () => {
    it('should return allowed if feature is enabled', async () => {
      jest.spyOn(service, 'getUserSubscription').mockResolvedValue({
        plan: 'FREE',
        status: 'ACTIVE',
        features: ['STORY_GENERATION'],
        limits: {},
      });

      const result = await service.canAccessFeature(
        'user-1',
        'STORY_GENERATION',
      );
      expect(result.allowed).toBe(true);
    });

    it('should return not allowed if feature is disabled', async () => {
      jest.spyOn(service, 'getUserSubscription').mockResolvedValue({
        plan: 'FREE',
        status: 'ACTIVE',
        features: ['STORY_GENERATION'],
        limits: {},
      });

      const result = await service.canAccessFeature('user-1', 'PDF_EXPORT');
      expect(result.allowed).toBe(false);
    });
  });

  describe('checkLimit', () => {
    it('should allow if limit is not exceeded', async () => {
      jest.spyOn(service, 'getUserSubscription').mockResolvedValue({
        plan: 'FREE',
        status: 'ACTIVE',
        features: [],
        limits: { 'STORIES_PER_MONTH': 3 },
      });

      mockSupabaseBuilder.then.mockImplementationOnce((cb) => cb({ count: 1 }));

      const result = await service.checkLimit('user-1', 'STORIES_PER_MONTH');
      expect(result.allowed).toBe(true);
      expect(result.current).toBe(1);
      expect(result.limit).toBe(3);
    });

    it('should deny if limit is exceeded', async () => {
      jest.spyOn(service, 'getUserSubscription').mockResolvedValue({
        plan: 'FREE',
        status: 'ACTIVE',
        features: [],
        limits: { 'STORIES_PER_MONTH': 3 },
      });

      mockSupabaseBuilder.then.mockImplementationOnce((cb) => cb({ count: 3 }));

      const result = await service.checkLimit('user-1', 'STORIES_PER_MONTH');
      expect(result.allowed).toBe(false);
      expect(result.current).toBe(3);
      expect(result.limit).toBe(3);
    });
  });
});
