package marketplace

import (
	"errors"

	"gorm.io/gorm"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
)

// Vanity numbers (渠道靓号) for the marketplace side.
//
// The number table, the pattern vocabulary and the operator pricing live in
// model/vanity.go; this file owns what needs the listing table: buying a number
// for one of the seller's own channels. A number is globally unique, a listing
// carries at most one, and the SC debit commits in the same transaction, so a
// failed purchase never leaves a number reserved or an SC balance short.

// PurchaseVanityNumber buys number with SC for userID and, when listingID is
// positive, binds it to that listing. The listing must belong to the buyer.
func PurchaseVanityNumber(userID int64, rawNumber string, listingID int64) (*model.VanityNumber, int64, error) {
	if userID <= 0 {
		return nil, 0, common.NewMessage("Invalid vanity purchase")
	}
	number, pattern, tier, err := model.ResolveVanitySale(rawNumber)
	if err != nil {
		return nil, 0, err
	}
	if tier == nil {
		return nil, 0, common.NewMessage("This number is not for sale")
	}
	now := common.GetTimestamp()
	var purchased model.VanityNumber
	err = model.DB.Transaction(func(tx *gorm.DB) error {
		if listingID > 0 {
			var listing Listing
			if err := tx.Select("id", "seller_id").Where("id = ?", listingID).Take(&listing).Error; err != nil {
				if errors.Is(err, gorm.ErrRecordNotFound) {
					return common.NewMessage("Listing not found")
				}
				return err
			}
			if listing.SellerID != userID {
				return common.NewMessage("Listing does not belong to the caller")
			}
			var bound int64
			if err := tx.Model(&model.VanityNumber{}).Where("listing_id = ?", listingID).Count(&bound).Error; err != nil {
				return err
			}
			if bound > 0 {
				return common.NewMessage("The listing already has a vanity number")
			}
		}
		var taken int64
		if err := tx.Model(&model.VanityNumber{}).Where("number = ?", number).Count(&taken).Error; err != nil {
			return err
		}
		if taken > 0 {
			return model.ErrVanityTaken
		}
		if err := model.DebitSCForVanityTx(tx, userID, tier.PriceSC, number, now); err != nil {
			return err
		}
		purchased = model.VanityNumber{
			Number:    number,
			UserId:    userID,
			ListingId: listingID,
			TierCode:  tier.Code,
			Pattern:   pattern,
			PriceSC:   tier.PriceSC,
			CreatedAt: now,
		}
		// The unique index on number is the final guard for a racing purchase.
		if err := tx.Create(&purchased).Error; err != nil {
			return model.ErrVanityTaken
		}
		return nil
	})
	if err != nil {
		return nil, 0, err
	}
	// The balance is read after the commit so it reflects the debit.
	account, err := model.GetSCAccount(userID)
	if err != nil {
		return nil, 0, err
	}
	return &purchased, account.Balance, nil
}

// VanityNumberForListing returns the vanity number bound to one listing, or "".
func VanityNumberForListing(listingID int64) string {
	if listingID <= 0 {
		return ""
	}
	numbers, err := model.VanityNumbersByListing([]int64{listingID})
	if err != nil {
		return ""
	}
	return numbers[listingID]
}
