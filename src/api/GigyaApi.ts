import { Logger } from 'homebridge';
import { BLUEAIR_API_TIMEOUT, getGigyaConfig } from './Consts.js';
import { Region } from '../platformUtils.js';

const MAX_RETRIES = 3;

type GigyaLoginResponse = {
  sessionInfo?: { sessionToken: string; sessionSecret: string };
};

type GigyaJWTResponse = {
  id_token?: string;
};

export default class GigyaApi {
  private api_key: string;
  private gigyaApiUrl: string;

  constructor(
    private readonly username: string,
    private readonly password: string,
    region: Region,
    private readonly logger: Logger,
  ) {
    const config = getGigyaConfig(region);

    this.logger.debug(`Creating Gigya API instance for region: ${region}`);

    this.api_key = config.apiKey;
    this.gigyaApiUrl = `https://accounts.${config.gigyaRegion}.gigya.com`;
  }

  public async getGigyaSession(): Promise<{ token: string; secret: string }> {
    const params = new URLSearchParams({
      apiKey: this.api_key,
      loginID: this.username,
      password: this.password,
      targetEnv: 'mobile',
    });

    const response = await this.apiCall<GigyaLoginResponse>('/accounts.login', params.toString());

    if (!response.sessionInfo) {
      throw new Error('Gigya session error: missing sessionInfo');
    }

    this.logger.debug('Gigya session received');
    return {
      token: response.sessionInfo.sessionToken,
      secret: response.sessionInfo.sessionSecret,
    };
  }

  public async getGigyaJWT(token: string, secret: string): Promise<{ jwt: string }> {
    const params = new URLSearchParams({
      oauth_token: token,
      secret: secret,
      targetEnv: 'mobile',
    });

    const response = await this.apiCall<GigyaJWTResponse>('/accounts.getJWT', params.toString());

    if (!response.id_token) {
      throw new Error('Gigya JWT error: missing id_token');
    }

    this.logger.debug('Gigya JWT received');
    return {
      jwt: response.id_token,
    };
  }

  private async apiCall<T>(url: string, data: string, retries = MAX_RETRIES): Promise<T> {
    try {
      const response = await fetch(`${this.gigyaApiUrl}${url}?${data}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: '*/*',
          Connection: 'keep-alive',
          'Accept-Encoding': 'gzip, deflate, br',
        },
        signal: AbortSignal.timeout(BLUEAIR_API_TIMEOUT),
      });
      const json = await response.json();
      if (response.status !== 200) {
        throw new Error(`API call error with status ${response.status}: ${response.statusText}`);
      }
      return json as T;
    } catch (error) {
      this.logger.error(`API call failed: ${error}`);
      if (retries > 0) {
        this.logger.debug(`Retrying API call (${retries} retries left)...`);
        return this.apiCall<T>(url, data, retries - 1);
      } else {
        throw new Error(`API call failed after ${MAX_RETRIES} retries`, { cause: error });
      }
    }
  }
}
