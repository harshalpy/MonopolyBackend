import { AppError } from "@/lib/errors";
import { toNodeHandler } from "better-auth/node";
import { Router, type RequestHandler } from "express";
import { AUTH_BASE_PATH, type SocialProvider } from "@/modules/auth/auth";

export interface AuthRouterDependencies {
    handleAuthRequest: (request: Request) => Promise<Response>;
    socialProviders: readonly SocialProvider[];
}

interface ProvidersResponse {
    emailPassword: true;
    social: readonly SocialProvider[];
}

const GOOGLE_AUTHORIZE_HOST = "accounts.google.com";

const googleOnlyProxy: RequestHandler = (req, _res, next) => {
    const target = req.query.authorizationURL;
    const url = typeof target === "string" ? URL.parse(target) : null;
    const google = url?.protocol === "https:" && url.hostname === GOOGLE_AUTHORIZE_HOST;
    if (!google || url.port !== "" || url.hash !== "") {
        throw new AppError(400, "VALIDATION_ERROR", "Only Google sign-in can use this redirect");
    }
    next();
};

export function authRouter({ handleAuthRequest, socialProviders }: AuthRouterDependencies): Router {
    const router = Router();
    router.get(`${AUTH_BASE_PATH}/providers`, (_req, res) => {
        const body: ProvidersResponse = { emailPassword: true, social: socialProviders };
        res.set("Cache-Control", "no-store").json(body);
    });
    router.all(`${AUTH_BASE_PATH}/expo-authorization-proxy`, googleOnlyProxy);
    router.all(`${AUTH_BASE_PATH}/*splat`, toNodeHandler(handleAuthRequest));
    return router;
}
