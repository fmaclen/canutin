package main

import (
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"

	"ganigeorgiev.com/pocketbase/dbx"
	validation "ganigeorgiev.com/pocketbase/ozzo-validation/v4"
	"ganigeorgiev.com/pocketbase/pocketbase/apis"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"ganigeorgiev.com/pocketbase/pocketbase/tools/search"
	"ganigeorgiev.com/pocketbase/pocketbase/tools/security"
	"ganigeorgiev.com/pocketbase/pocketbase/tools/types"
)

const (
	apiKeyPrefix = "canutin_"
	// Custom data on the request's auth record; empty for signed-in sessions.
	apiKeyScopeField = "apiKeyScope"
)

// Collections an API key can reach, and whether a write key may change their records. Anything
// missing here is off limits, relations included.
var apiKeyCollections = map[string]bool{
	"accounts":               true,
	"accountBalances":        true,
	"assets":                 true,
	"assetBalances":          true,
	"balanceTypes":           true,
	"currencies":             true,
	"exchangeRates":          true,
	"securities":             true,
	"securityBalances":       true,
	"securityTransactions":   true,
	"transactionLabels":      true,
	"transactions":           true,
	"accountShares":          false,
	"assetShares":            false,
	"importSessions":         false,
	"latestAccountBalances":  false,
	"latestAssetBalances":    false,
	"latestSecurityBalances": false,
}

// Routes outside the record API that an API key can call, and whether they need a write key.
var apiKeyRoutes = map[string]bool{
	"GET /api/health":                                       false,
	"GET /api/canutin/config":                               false,
	"GET /api/canutin/skill":                                false,
	"GET /api/canutin/whoami":                               false,
	"POST /api/canutin/import":                              true,
	"POST /api/canutin/import/revert":                       true,
	"POST /api/canutin/securities/with-initial-transaction": true,
}

// Fields that tie an account to a bank. Unlinking clears only the connection, so the others mark an
// account that can still be matched to its bank again.
var bankLinkFields = []string{"connection", "externalId", "externalMask"}

var backRelationRe = regexp.MustCompile(`^(\w+)_via_\w+$`)

type createAPIKeyBody struct {
	Name      string `json:"name"`
	Scope     string `json:"scope"`
	ExpiresAt string `json:"expiresAt"`
}

// authenticateAPIKey signs the request in as the key's owner. Unknown, expired and revoked keys are
// left unresolved, which PocketBase answers with the same 401 as any other unknown token.
func authenticateAPIKey(re *core.RequestEvent) error {
	token := re.Request.Header.Get("Authorization")
	if len(token) > 7 && strings.EqualFold(token[:7], "Bearer ") {
		token = token[7:]
	}
	if !strings.HasPrefix(token, apiKeyPrefix) {
		return re.Next()
	}

	key, err := re.App.FindFirstRecordByData("apiKeys", "digest", security.SHA256(token))
	if errors.Is(err, sql.ErrNoRows) {
		return re.Next()
	}
	if err != nil {
		return re.InternalServerError("Failed to check API key", err)
	}
	now := types.NowDateTime()
	if expiresAt := key.GetDateTime("expiresAt"); !expiresAt.IsZero() && !now.Before(expiresAt) {
		return re.Next()
	}

	owner, err := re.App.FindRecordById("users", key.GetString("owner"))
	if errors.Is(err, sql.ErrNoRows) {
		return re.Next()
	}
	if err != nil {
		return re.InternalServerError("Failed to check API key", err)
	}
	owner.SetRaw(apiKeyScopeField, key.GetString("scope"))
	re.Auth = owner

	// Minute precision keeps a busy script from turning every read into a database write.
	if now.Sub(key.GetDateTime("lastUsedAt")) >= time.Minute {
		if _, err := re.App.NonconcurrentDB().Update(
			"apiKeys", dbx.Params{"lastUsedAt": now.String()}, dbx.HashExp{"id": key.Id},
		).Execute(); err != nil {
			logEvent("apiKeys", fmt.Sprintf("failed to record last use of key %s", key.Id), err)
		}
	}
	return re.Next()
}

// authorizeAPIKey limits API keys to the routes and collections listed above. What a key can do
// with an individual record is still decided by the collection's rules.
func authorizeAPIKey(re *core.RequestEvent) error {
	if re.Auth == nil || re.Auth.GetString(apiKeyScopeField) == "" {
		return re.Next()
	}

	needsWrite, allowed := apiKeyRoutes[re.Request.Pattern]
	switch re.Request.Pattern {
	case "GET /api/collections/{collection}/records",
		"GET /api/collections/{collection}/records/{id}",
		"POST /api/collections/{collection}/records",
		"PATCH /api/collections/{collection}/records/{id}",
		"DELETE /api/collections/{collection}/records/{id}":
		collection, err := re.App.FindCachedCollectionByNameOrId(re.Request.PathValue("collection"))
		if err != nil {
			return re.NotFoundError("Missing collection context.", err)
		}
		writable, readable := apiKeyCollections[collection.Name]
		needsWrite = !strings.HasPrefix(re.Request.Pattern, "GET ")
		allowed = readable && (writable || !needsWrite)
		if allowed {
			if err := checkAPIKeyQuery(re, collection); err != nil {
				return err
			}
		}
	}

	if !allowed {
		return re.ForbiddenError("API keys cannot make this request", nil)
	}
	if needsWrite && re.Auth.GetString(apiKeyScopeField) != "write" {
		return re.ForbiddenError("This API key is read-only", nil)
	}
	return re.Next()
}

// checkAPIKeyQuery keeps expand, filter and sort within the collections an API key can reach, and away
// from the share emails hidden by hideShareEmailFromAPIKey. PocketBase's own parser finds the field
// paths, so quoted text and comments are never mistaken for one.
func checkAPIKeyQuery(re *core.RequestEvent, collection *core.Collection) error {
	query := re.Request.URL.Query()
	guard := &apiKeyFieldGuard{app: re.App, collection: collection}

	for _, path := range strings.Split(query.Get("expand"), ",") {
		if path = strings.TrimSpace(path); path != "" && !guard.reachable(strings.Split(path, "."), true) {
			guard.denied = true
		}
	}
	if raw := query.Get(search.SortQueryParam); raw != "" {
		for _, field := range search.ParseSortFromString(raw) {
			// A refusal is recorded on the guard
			_, _ = field.BuildExpr(guard)
		}
	}
	var filterErr error
	if raw := query.Get(search.FilterQueryParam); raw != "" {
		_, filterErr = search.FilterData(raw).BuildExpr(guard)
	}

	if guard.denied {
		return re.ForbiddenError("API keys cannot use this field or relation", nil)
	}
	// A filter that cannot be checked in full must not run
	if filterErr != nil {
		return re.BadRequestError("Invalid filter", filterErr)
	}
	return nil
}

// apiKeyFieldGuard is a PocketBase field resolver that checks field paths instead of building SQL.
type apiKeyFieldGuard struct {
	app        core.App
	collection *core.Collection
	denied     bool
}

func (g *apiKeyFieldGuard) UpdateQuery(*dbx.SelectQuery) error {
	return nil
}

// Resolve only sees what PocketBase looks up as a field. It handles its date macros, @random and @rowid
// itself, so a path starting with @ is @request or @collection, which can reach any collection.
func (g *apiKeyFieldGuard) Resolve(path string) (*search.ResolverResult, error) {
	segments := strings.Split(path, ".")
	last := len(segments) - 1
	// Drops modifiers such as ":lower"
	field, _, _ := strings.Cut(segments[last], ":")
	if strings.HasPrefix(path, "@") || field == "recipientEmail" || !g.reachable(segments[:last], false) {
		g.denied = true
		return nil, errors.New("field is not available to API keys")
	}
	return &search.ResolverResult{Identifier: "1"}, nil
}

// reachable follows a chain of relations. Names that are not relations end the chain, unless every
// one has to be a relation, as in expand.
func (g *apiKeyFieldGuard) reachable(relations []string, strict bool) bool {
	current := g.collection
	for _, name := range relations {
		target := ""
		if match := backRelationRe.FindStringSubmatch(name); match != nil {
			target = match[1]
		} else if relation, ok := current.Fields.GetByName(name).(*core.RelationField); ok {
			target = relation.CollectionId
		}
		if target == "" {
			return !strict
		}
		next, err := g.app.FindCachedCollectionByNameOrId(target)
		if err != nil {
			return false
		}
		if _, readable := apiKeyCollections[next.Name]; !readable {
			return false
		}
		current = next
	}
	return true
}

// hideShareEmailFromAPIKey removes the recipient's email from every share an API key reads, expanded
// ones included. The rest of a share is needed to work out what shared records are worth.
func hideShareEmailFromAPIKey(e *core.RecordEnrichEvent) error {
	if auth := e.RequestInfo.Auth; auth != nil && auth.GetString(apiKeyScopeField) != "" {
		e.Record.Hide("recipientEmail")
	}
	return e.Next()
}

// validateAPIKeyAccountWrite keeps API keys from linking, unlinking or remapping an account's bank
// connection, which signed-in users do through ordinary account updates.
func validateAPIKeyAccountWrite(e *core.RecordRequestEvent) error {
	if e.Auth == nil || e.Auth.GetString(apiKeyScopeField) == "" {
		return e.Next()
	}
	for _, field := range bankLinkFields {
		if e.Record.GetString(field) != e.Record.Original().GetString(field) {
			return e.ForbiddenError("API keys cannot change an account's bank connection", nil)
		}
	}
	if e.Record.IsNew() {
		return e.Next()
	}
	// PocketBase saves every field, so a link made since the record was read would be undone. Only
	// what the key changed is carried over to the current record.
	changed, err := e.Record.IgnoreUnchangedFields(true).DBExport(e.App)
	if err != nil {
		return e.InternalServerError("Failed to read changes", err)
	}
	return continueWithCurrentRecord(e, e.Collection.UpdateRule, func(_ core.App, current *core.Record) error {
		current.Load(changed)
		return nil
	})
}

func validateAPIKeyDeleteRequest(e *core.RecordRequestEvent) error {
	if e.Auth == nil || e.Auth.GetString(apiKeyScopeField) == "" {
		return e.Next()
	}
	return continueWithCurrentRecord(e, e.Collection.DeleteRule, func(txApp core.App, current *core.Record) error {
		return checkAPIKeyDelete(txApp, e.Auth, current)
	})
}

// continueWithCurrentRecord reloads the record, checks it and finishes the request in one transaction.
// Writes run one at a time, so a link, share or change of owner made while the request runs is either
// seen here or waits for it to finish. PocketBase responds only after the transaction commits.
func continueWithCurrentRecord(e *core.RecordRequestEvent, rule *string, check func(txApp core.App, current *core.Record) error) error {
	info, err := e.RequestInfo()
	if err != nil {
		return e.BadRequestError("", err)
	}
	app := e.App
	defer func() { e.App = app }()
	return app.RunInTransaction(func(txApp core.App) error {
		current, err := txApp.FindRecordById(e.Collection, e.Record.Id)
		if errors.Is(err, sql.ErrNoRows) {
			return e.NotFoundError("", err)
		}
		if err != nil {
			return e.InternalServerError("Failed to check record", err)
		}
		allowed, err := txApp.CanAccessRecord(current, info, rule)
		if err != nil {
			return e.InternalServerError("Failed to check record", err)
		}
		if !allowed {
			return e.NotFoundError("", nil)
		}
		if err := check(txApp, current); err != nil {
			return err
		}
		e.App = txApp
		e.Record = current
		return e.Next()
	})
}

// checkAPIKeyDelete refuses to let an API key delete a record along with a bank link, shares or
// transaction rules, which keys cannot manage.
func checkAPIKeyDelete(app core.App, auth, record *core.Record) error {
	if auth == nil || auth.GetString(apiKeyScopeField) == "" {
		return nil
	}
	if record.Collection().Name == "accounts" {
		for _, field := range bankLinkFields {
			if record.GetString(field) != "" {
				return apis.NewForbiddenError("API keys cannot delete an account with a bank connection", nil)
			}
		}
	}
	for _, dependent := range []struct{ parent, collection, relation, message string }{
		{"accounts", "accountShares", "account", "API keys cannot delete a shared account or asset"},
		{"assets", "assetShares", "asset", "API keys cannot delete a shared account or asset"},
		{"accounts", "transactionRules", "account", "API keys cannot delete an account used by a transaction rule"},
		{"transactionLabels", "transactionRules", "label", "API keys cannot delete a label used by a transaction rule"},
	} {
		if dependent.parent != record.Collection().Name {
			continue
		}
		_, err := app.FindFirstRecordByData(dependent.collection, dependent.relation, record.Id)
		if err == nil {
			return apis.NewForbiddenError(dependent.message, nil)
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return apis.NewInternalServerError("Failed to check "+dependent.collection, err)
		}
	}
	return nil
}

func apiKeyMetadata(key *core.Record) map[string]any {
	metadata := map[string]any{
		"id":    key.Id,
		"name":  key.GetString("name"),
		"scope": key.GetString("scope"),
	}
	for _, field := range []string{"expiresAt", "lastUsedAt", "created"} {
		metadata[field] = ""
		if date := key.GetDateTime(field); !date.IsZero() {
			metadata[field] = date.Time().UTC().Format("2006-01-02T15:04:05.000Z")
		}
	}
	return metadata
}

func listAPIKeysHandler(app core.App) func(*core.RequestEvent) error {
	return func(re *core.RequestEvent) error {
		keys, err := app.FindRecordsByFilter("apiKeys", "owner = {:owner}", "-created,-id", 0, 0,
			map[string]any{"owner": re.Auth.Id},
		)
		if err != nil {
			return re.InternalServerError("Failed to list API keys", err)
		}
		items := make([]map[string]any, 0, len(keys))
		for _, key := range keys {
			items = append(items, apiKeyMetadata(key))
		}
		return re.JSON(http.StatusOK, map[string]any{"items": items})
	}
}

func createAPIKeyHandler(app core.App) func(*core.RequestEvent) error {
	return func(re *core.RequestEvent) error {
		// Everyone who opens the demo shares its account, so a key would outlive the visit.
		if re.Auth.Email() == demoEmail {
			return re.ForbiddenError("API keys are not available in the demo", nil)
		}

		var body createAPIKeyBody
		if err := re.BindBody(&body); err != nil {
			return re.BadRequestError("Invalid request body", err)
		}
		if body.Scope == "" {
			body.Scope = "read"
		}
		var expiresAt time.Time
		if body.ExpiresAt != "" {
			var err error
			if expiresAt, err = time.Parse(time.RFC3339, body.ExpiresAt); err != nil || !expiresAt.After(time.Now()) {
				return re.BadRequestError("Failed to create API key", validation.Errors{
					"expiresAt": validation.NewError("api_key_expiry_invalid", "Expiry must be a future date and time"),
				})
			}
		}

		collection, err := app.FindCollectionByNameOrId("apiKeys")
		if err != nil {
			return re.InternalServerError("API key collection not found", err)
		}
		// 43 random letters and digits carry 256 bits, so an unsalted digest cannot be reversed.
		secret := apiKeyPrefix + security.RandomString(43)
		key := core.NewRecord(collection)
		key.Set("owner", re.Auth.Id)
		key.Set("name", strings.TrimSpace(body.Name))
		key.Set("scope", body.Scope)
		key.Set("expiresAt", expiresAt)
		key.Set("digest", security.SHA256(secret))
		if err := app.Save(key); err != nil {
			var invalid validation.Errors
			if errors.As(err, &invalid) {
				return re.BadRequestError("Failed to create API key", invalid)
			}
			return re.InternalServerError("Failed to create API key", err)
		}

		re.Response.Header().Set("Cache-Control", "no-store")
		return re.JSON(http.StatusOK, map[string]any{"key": apiKeyMetadata(key), "secret": secret})
	}
}

func revokeAPIKeyHandler(app core.App) func(*core.RequestEvent) error {
	return func(re *core.RequestEvent) error {
		key, err := app.FindFirstRecordByFilter("apiKeys", "id = {:id} && owner = {:owner}",
			map[string]any{"id": re.Request.PathValue("id"), "owner": re.Auth.Id},
		)
		if errors.Is(err, sql.ErrNoRows) {
			return re.NotFoundError("API key not found", nil)
		}
		if err != nil {
			return re.InternalServerError("Failed to find API key", err)
		}
		if err := app.Delete(key); err != nil {
			return re.InternalServerError("Failed to revoke API key", err)
		}
		return re.NoContent(http.StatusNoContent)
	}
}
