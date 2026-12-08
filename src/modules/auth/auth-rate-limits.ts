import type { ConfigService } from "@/modules/config/service/config";

type AuthRateGroup = "default" | "signIn" | "signUp" | "passwordReset";

interface AuthRateRule {
    window: number;
    max: number;
}

export function authRateGroup(path: string): AuthRateGroup {
    if (path.startsWith("/sign-up")) return "signUp";
    if (
        path.startsWith("/sign-in") ||
        path.startsWith("/change-password") ||
        path.startsWith("/change-email")
    ) {
        return "signIn";
    }
    if (
        path === "/request-password-reset" ||
        path === "/send-verification-email" ||
        path.startsWith("/forget-password")
    ) {
        return "passwordReset";
    }
    return "default";
}

export function authRateRule(config: ConfigService, basePath: string) {
    return async (request: Request): Promise<AuthRateRule> => {
        const pathname = new URL(request.url).pathname;
        const path = pathname.startsWith(basePath) ? pathname.slice(basePath.length) : pathname;
        const rules = await config.get("auth.rateLimit");
        return rules[authRateGroup(path)];
    };
}
