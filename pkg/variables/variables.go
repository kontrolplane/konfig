package variables

// ServerServiceConfiguration holds the authentication-related environment
// variables. The names mirror kontrolplane so both backends configure alike.
type ServerServiceConfiguration struct {
	JwtSigningToken    string `env:"JWT_SIGNING_TOKEN"`
	JwtTokenExpiry     int    `env:"JWT_TOKEN_EXPIRY" envDefault:"72"`
	GithubClientId     string `env:"GITHUB_CLIENT_ID"`
	GithubClientSecret string `env:"GITHUB_CLIENT_SECRET"`
	GithubCallbackURL  string `env:"GITHUB_CALLBACK_URL" envDefault:"http://localhost:10720/authentication/github/callback"`
	FrontendURL        string `env:"FRONTEND_URL" envDefault:"http://localhost:5173"`
	// Optional username/password login, enabled only when both are set. Lets the
	// CLI and API authenticate without GitHub OAuth (local stacks, testing).
	BasicAuthUser     string `env:"BASIC_AUTH_USER"`
	BasicAuthPassword string `env:"BASIC_AUTH_PASSWORD"`
}
