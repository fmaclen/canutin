package main

import (
	"cmp"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"

	"ganigeorgiev.com/pocketbase/dbx"
	validation "ganigeorgiev.com/pocketbase/ozzo-validation/v4"
	"ganigeorgiev.com/pocketbase/pocketbase/apis"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"ganigeorgiev.com/pocketbase/pocketbase/tools/router"
	"ganigeorgiev.com/pocketbase/pocketbase/tools/security"
	"ganigeorgiev.com/pocketbase/pocketbase/tools/types"
)

const (
	transactionRulePreviewSize = 5
	// Custom data on an updated transaction whose balance inputs stayed the same. Recalculating would
	// add a snapshot that overrides a newer balance entered by hand.
	balanceUnaffectedField = "balanceUnaffected"
)

type transactionRule struct {
	normalizedText string
	accountID      string
}

type transactionRuleDraft struct {
	DescriptionContains string `json:"descriptionContains"`
	Account             string `json:"account"`
	Label               string `json:"label"`
	ExcludeFromTotals   bool   `json:"excludeFromTotals"`
}

type applyTransactionRuleBody struct {
	transactionRuleDraft
	Fingerprint string `json:"fingerprint"`
}

type transactionRuleChange struct {
	transactionID string
	accountID     string
	date          string
	value         float64
	addLabel      bool
	exclude       bool
}

type transactionRuleMatches struct {
	total          int
	previewIDs     []string
	changes        []transactionRuleChange
	labelAdditions int
	exclusions     int
	fingerprint    string
}

func (rule transactionRule) matches(accountID, normalizedDescription string) bool {
	return rule.normalizedText != "" &&
		(rule.accountID == "" || rule.accountID == accountID) &&
		strings.Contains(normalizedDescription, rule.normalizedText)
}

// saveNewTransaction reads the rules in the transaction that saves the record, because PocketBase
// rejects a record whose label was deleted in the meantime.
func saveNewTransaction(app core.App, transaction *core.Record) error {
	return app.RunInTransaction(func(txApp core.App) error {
		rules, err := txApp.FindRecordsByFilter("transactionRules",
			"owner = {:owner} && paused = false", "", 0, 0,
			map[string]any{"owner": transaction.GetString("owner")},
		)
		if err != nil {
			return fmt.Errorf("find transaction rules: %w", err)
		}
		accountID := transaction.GetString("account")
		description := normalizeDescription(transaction.GetString("description"))
		for _, record := range rules {
			rule := transactionRule{
				normalizedText: normalizeDescription(record.GetString("descriptionContains")),
				accountID:      record.GetString("account"),
			}
			if !rule.matches(accountID, description) {
				continue
			}
			transaction.Set("labels+", record.GetString("label"))
			if record.GetBool("excludeFromTotals") && transaction.GetDateTime("excluded").IsZero() {
				transaction.Set("excluded", boolToTimestamp(true))
			}
		}
		return txApp.Save(transaction)
	})
}

func validateTransactionRule(e *core.RecordEvent) error {
	e.Record.Set("descriptionContains", strings.TrimSpace(e.Record.GetString("descriptionContains")))
	if err := validateSecurityOwnerImmutable(e.Record); err != nil {
		return err
	}
	for field, collection := range map[string]string{"account": "accounts", "label": "transactionLabels"} {
		if e.Record.GetString(field) == "" {
			continue
		}
		if err := validateParentOwner(e.App, e.Record, collection, field); err != nil {
			return err
		}
	}
	if !e.Record.GetBool("excludeFromTotals") && e.Record.GetString("label") == "" {
		return validation.Errors{
			"label": validation.NewError("transaction_rule_action_required", "Choose at least one action"),
		}
	}
	return e.Next()
}

// deleteLabelOnlyRules removes the rules that would be left without an action. The others only lose
// the label.
func deleteLabelOnlyRules(e *core.RecordEvent) error {
	app := e.App
	defer func() { e.App = app }()
	return app.RunInTransaction(func(txApp core.App) error {
		rules, err := txApp.FindRecordsByFilter("transactionRules",
			"label = {:label} && excludeFromTotals = false", "", 0, 0,
			map[string]any{"label": e.Record.Id},
		)
		if err != nil {
			return fmt.Errorf("find rules for deleted label: %w", err)
		}
		for _, rule := range rules {
			if err := txApp.Delete(rule); err != nil {
				return fmt.Errorf("delete rule for deleted label: %w", err)
			}
		}
		e.App = txApp
		return e.Next()
	})
}

// findTransactionRuleMatches finds the owner's transactions a draft matches and what its actions would
// change in them. The fingerprint identifies exactly those changes and the money they move, so that
// applying them can be refused once they are no longer what the user confirmed.
func findTransactionRuleMatches(app core.App, ownerID string, draft transactionRuleDraft) (*transactionRuleMatches, error) {
	rule := transactionRule{
		normalizedText: normalizeDescription(draft.DescriptionContains),
		accountID:      draft.Account,
	}
	if rule.normalizedText == "" {
		return nil, apis.NewBadRequestError("Description text is required", nil)
	}
	for _, relation := range []struct{ collection, id, message string }{
		{"accounts", draft.Account, "Account not found"},
		{"transactionLabels", draft.Label, "Label not found"},
	} {
		if relation.id == "" {
			continue
		}
		record, err := app.FindRecordById(relation.collection, relation.id)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("check %s: %w", relation.collection, err)
		}
		if err != nil || record.GetString("owner") != ownerID {
			return nil, apis.NewNotFoundError(relation.message, nil)
		}
	}

	rows, err := app.DB().Select("transactions.id", "transactions.account", "transactions.date",
		"transactions.value", "transactions.description", "transactions.labels", "transactions.excluded").
		From("transactions").
		InnerJoin("accounts", dbx.NewExp("accounts.id = transactions.account")).
		Where(dbx.HashExp{"transactions.owner": ownerID, "accounts.owner": ownerID}).
		OrderBy("transactions.date DESC", "transactions.created DESC", "transactions.id DESC").
		Rows()
	if err != nil {
		return nil, fmt.Errorf("find transactions: %w", err)
	}
	defer rows.Close()

	// Different descriptions are shown before repeats of the same one, so an unwanted match isn't
	// hidden behind a frequent merchant.
	matches := &transactionRuleMatches{}
	var distinctIDs, repeatedIDs []string
	seen := map[string]struct{}{}
	for rows.Next() {
		var id, accountID, date, description, excluded string
		var value float64
		var labels types.JSONArray[string]
		if err := rows.Scan(&id, &accountID, &date, &value, &description, &labels, &excluded); err != nil {
			return nil, fmt.Errorf("read transaction: %w", err)
		}
		description = normalizeDescription(description)
		if !rule.matches(accountID, description) {
			continue
		}
		matches.total++
		if _, repeated := seen[description]; !repeated && len(distinctIDs) < transactionRulePreviewSize {
			seen[description] = struct{}{}
			distinctIDs = append(distinctIDs, id)
		} else if len(repeatedIDs) < transactionRulePreviewSize {
			repeatedIDs = append(repeatedIDs, id)
		}

		change := transactionRuleChange{
			transactionID: id,
			accountID:     accountID,
			date:          date,
			value:         value,
			addLabel:      draft.Label != "" && !slices.Contains(labels, draft.Label),
			exclude:       draft.ExcludeFromTotals && excluded == "",
		}
		if change.addLabel {
			matches.labelAdditions++
		}
		if change.exclude {
			matches.exclusions++
		}
		if change.addLabel || change.exclude {
			matches.changes = append(matches.changes, change)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read transactions: %w", err)
	}
	ids := append(distinctIDs, repeatedIDs...)
	matches.previewIDs = ids[:min(len(ids), transactionRulePreviewSize)]

	slices.SortFunc(matches.changes, func(a, b transactionRuleChange) int {
		return cmp.Compare(a.transactionID, b.transactionID)
	})
	matches.fingerprint = security.SHA256(fmt.Sprintf("%q %q %q %v", rule.normalizedText, draft.Account, draft.Label, matches.changes))
	return matches, nil
}

func previewTransactionRuleHandler(app core.App) func(*core.RequestEvent) error {
	return func(re *core.RequestEvent) error {
		var draft transactionRuleDraft
		if err := re.BindBody(&draft); err != nil {
			return re.BadRequestError("Invalid request body", err)
		}
		matches, err := findTransactionRuleMatches(app, re.Auth.Id, draft)
		if err != nil {
			return transactionRuleError(re, "Failed to preview rule", err)
		}

		transactions, err := app.FindRecordsByIds("transactions", matches.previewIDs)
		if err != nil {
			return re.InternalServerError("Failed to preview rule", err)
		}
		slices.SortFunc(transactions, func(a, b *core.Record) int {
			return cmp.Or(
				cmp.Compare(b.GetString("date"), a.GetString("date")),
				cmp.Compare(b.GetString("created"), a.GetString("created")),
				cmp.Compare(b.Id, a.Id),
			)
		})
		if err := apis.EnrichRecords(re, transactions, "account", "labels"); err != nil {
			return re.InternalServerError("Failed to preview rule", err)
		}
		return re.JSON(http.StatusOK, map[string]any{
			"total":          matches.total,
			"changes":        len(matches.changes),
			"labelAdditions": matches.labelAdditions,
			"exclusions":     matches.exclusions,
			"fingerprint":    matches.fingerprint,
			"transactions":   transactions,
		})
	}
}

// applyTransactionRuleHandler runs a draft's actions on existing transactions once, all or nothing. It
// neither reads nor writes saved rules.
func applyTransactionRuleHandler(app core.App) func(*core.RequestEvent) error {
	return func(re *core.RequestEvent) error {
		var body applyTransactionRuleBody
		if err := re.BindBody(&body); err != nil {
			return re.BadRequestError("Invalid request body", err)
		}
		if body.Label == "" && !body.ExcludeFromTotals {
			return re.BadRequestError("Choose at least one action", nil)
		}

		updated := 0
		err := app.RunInTransaction(func(txApp core.App) error {
			matches, err := findTransactionRuleMatches(txApp, re.Auth.Id, body.transactionRuleDraft)
			if err != nil {
				return err
			}
			if matches.fingerprint != body.Fingerprint {
				return apis.NewApiError(http.StatusConflict, "The matching transactions changed", nil)
			}
			for _, change := range matches.changes {
				transaction, err := txApp.FindRecordById("transactions", change.transactionID)
				if err != nil {
					return fmt.Errorf("find transaction: %w", err)
				}
				if change.addLabel {
					transaction.Set("labels+", body.Label)
				}
				if change.exclude {
					transaction.Set("excluded", boolToTimestamp(true))
				} else {
					transaction.SetRaw(balanceUnaffectedField, true)
				}
				if err := txApp.Save(transaction); err != nil {
					return fmt.Errorf("save transaction: %w", err)
				}
			}
			updated = len(matches.changes)
			return nil
		})
		if err != nil {
			return transactionRuleError(re, "Failed to apply to existing transactions", err)
		}
		return re.JSON(http.StatusOK, map[string]any{"updated": updated})
	}
}

func transactionRuleError(re *core.RequestEvent, message string, err error) error {
	var apiErr *router.ApiError
	if errors.As(err, &apiErr) {
		return apiErr
	}
	var invalid validation.Errors
	if errors.As(err, &invalid) {
		return re.BadRequestError(message, invalid)
	}
	return re.InternalServerError(message, err)
}
