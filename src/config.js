export const DEFAULT_CONFIG = {
    VOICE_ASR_MODE: 'asr',
    ASR_COMMIT: 'final',
    MATCH_MIN_SCORE: 0.82,
    PARTIAL_MIN_SCORE: 0.92,
    POS_QUEUE_MAX: 200,
    LOG_LEVEL: 'info'
};

export function loadConfigFromEnv() {
    const params = new URLSearchParams(window.location.search);
    const config = { ...DEFAULT_CONFIG };

    Object.keys(DEFAULT_CONFIG).forEach(key => {
        if (params.has(key.toLowerCase())) {
            config[key] = params.get(key.toLowerCase());
        } else if (params.has(key)) {
            config[key] = params.get(key);
        }
    });

    if (window?.ENV_CONFIG) {
        Object.assign(config, window.ENV_CONFIG);
    }

    config.MATCH_MIN_SCORE = Number(config.MATCH_MIN_SCORE) || DEFAULT_CONFIG.MATCH_MIN_SCORE;
    config.PARTIAL_MIN_SCORE = Number(config.PARTIAL_MIN_SCORE) || DEFAULT_CONFIG.PARTIAL_MIN_SCORE;
    config.POS_QUEUE_MAX = Number(config.POS_QUEUE_MAX) || DEFAULT_CONFIG.POS_QUEUE_MAX;
    window.VOICE_LOG_LEVEL = config.LOG_LEVEL;

    return config;
}
